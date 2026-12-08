"""Tenant staff work: personal assignments and work supervised by the caller."""
from datetime import datetime, timezone
from typing import Literal
from uuid import uuid4
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field
from sqlalchemy import or_
from sqlalchemy.orm import Session
from amodb.database import get_db
from amodb.security import get_current_active_user
from amodb.apps.accounts import models as accounts
from amodb.apps.accounts.tenant_authority import is_tenant_admin
from . import models, schemas, services

router = APIRouter(prefix="/work", tags=["staff work"])
MANAGER_ROLES = {"ACCOUNTABLE_EXECUTIVE", "BASE_MAINTENANCE_MANAGER", "LINE_MAINTENANCE_MANAGER", "WORKSHOP_MANAGER", "QUALITY_MANAGER", "SAFETY_MANAGER", "FINANCE_MANAGER", "STORES_MANAGER", "HUMAN_RESOURCES_MANAGER", "MAINTENANCE_SUPERVISOR", "TECHNICAL_RECORDS_SUPERVISOR"}

def can_assign(user):
    role = getattr(user.role, "value", user.role)
    return bool(user.amo_id and (is_tenant_admin(user) or role in MANAGER_ROLES) and user.department_id)

def assert_assignment_scope(actor, owner):
    if not owner or not owner.is_active or owner.amo_id != actor.amo_id or not actor.department_id or owner.department_id != actor.department_id:
        raise HTTPException(404, "Choose an active officer in your department.")

class AssignmentCreate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    title: str = Field(min_length=1, max_length=255)
    description: str | None = Field(default=None, max_length=1024)
    owner_user_id: str
    due_at: AwareDatetime
    priority: int = Field(default=3, ge=1, le=5)

class ProgressUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: models.TaskStatus

@router.get("/tasks")
def work_tasks(view: Literal["mine", "team"] = "mine", state: Literal["open", "overdue", "completed", "all"] = "open", limit: int = Query(50, ge=1, le=100), offset: int = Query(0, ge=0, le=100000), db: Session = Depends(get_db), current_user: accounts.User = Depends(get_current_active_user)):
    field = models.Task.owner_user_id if view == "mine" else models.Task.supervisor_user_id
    query = db.query(models.Task).filter(models.Task.amo_id == current_user.amo_id, field == current_user.id)
    summary = {
        "open": query.filter(models.Task.status.in_([models.TaskStatus.OPEN, models.TaskStatus.IN_PROGRESS])).count(),
        "overdue": query.filter(models.Task.status.in_([models.TaskStatus.OPEN, models.TaskStatus.IN_PROGRESS]), models.Task.due_at < datetime.now(timezone.utc)).count(),
        "completed": query.filter(models.Task.status.in_([models.TaskStatus.DONE, models.TaskStatus.CANCELLED])).count(),
    }
    if state in ("open", "overdue"):
        query = query.filter(models.Task.status.in_([models.TaskStatus.OPEN, models.TaskStatus.IN_PROGRESS]))
    elif state == "completed":
        query = query.filter(models.Task.status.in_([models.TaskStatus.DONE, models.TaskStatus.CANCELLED]))
    if state == "overdue":
        query = query.filter(models.Task.due_at < datetime.now(timezone.utc))
    total = query.count()
    rows = query.order_by(models.Task.due_at.asc().nullslast(), models.Task.id.asc()).offset(offset).limit(limit).all()
    ids = {row.owner_user_id for row in rows if row.owner_user_id}
    names = {u.id: u.full_name or u.email for u in db.query(accounts.User).filter(accounts.User.amo_id == current_user.amo_id, accounts.User.id.in_(ids)).all()} if ids else {}
    return {"items": [schemas.TaskRead.model_validate(row).model_dump(mode="json") for row in rows], "people": names, "total": total, "limit": limit, "offset": offset, "can_assign": can_assign(current_user), "summary": summary}

@router.get("/assignees")
def assignees(q: str = Query("", max_length=80), db: Session = Depends(get_db), current_user: accounts.User = Depends(get_current_active_user)):
    if not can_assign(current_user):
        raise HTTPException(403, "Only department managers and supervisors can assign departmental work.")
    query = db.query(accounts.User).filter(accounts.User.amo_id == current_user.amo_id, accounts.User.department_id == current_user.department_id, accounts.User.is_active.is_(True))
    if q.strip(): query = query.filter(or_(accounts.User.full_name.ilike("%" + q.strip() + "%"), accounts.User.email.ilike("%" + q.strip() + "%"), accounts.User.staff_code.ilike("%" + q.strip() + "%")))
    return [{"id": u.id, "name": u.full_name or u.email} for u in query.order_by(accounts.User.full_name, accounts.User.id).limit(100).all()]

@router.post("/tasks", response_model=schemas.TaskRead, status_code=201)
def assign_work(payload: AssignmentCreate, db: Session = Depends(get_db), current_user: accounts.User = Depends(get_current_active_user)):
    if not can_assign(current_user): raise HTTPException(403, "Department manager or supervisor access is required.")
    owner = db.query(accounts.User).filter(accounts.User.id == payload.owner_user_id, accounts.User.amo_id == current_user.amo_id, accounts.User.department_id == current_user.department_id, accounts.User.is_active.is_(True)).first()
    assert_assignment_scope(current_user, owner)
    task = services.create_task(db, amo_id=current_user.amo_id, title=payload.title, description=payload.description, owner_user_id=owner.id, supervisor_user_id=current_user.id, due_at=payload.due_at, priority=payload.priority, entity_type="department_assignment", entity_id=str(uuid4()), metadata={"assigned_by_user_id": current_user.id, "department_id": current_user.department_id}, actor_user_id=current_user.id)
    db.commit(); db.refresh(task)
    return task

@router.patch("/tasks/{task_id}", response_model=schemas.TaskRead)
def progress(task_id: str, payload: ProgressUpdate, db: Session = Depends(get_db), current_user: accounts.User = Depends(get_current_active_user)):
    task = db.query(models.Task).filter(models.Task.id == task_id, models.Task.amo_id == current_user.amo_id).first()
    if not task or current_user.id not in (task.owner_user_id, task.supervisor_user_id): raise HTTPException(404, "Assignment not found.")
    if task.entity_type != "department_assignment": raise HTTPException(409, "Complete this work in its source application so its approval and evidence rules are retained.")
    if payload.status == models.TaskStatus.CANCELLED and current_user.id != task.supervisor_user_id: raise HTTPException(403, "Only the assigning supervisor can cancel work.")
    services.update_task_status(db, task=task, status=payload.status, actor_user_id=current_user.id)
    db.commit(); db.refresh(task)
    return task

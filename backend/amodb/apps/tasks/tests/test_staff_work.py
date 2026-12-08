from types import SimpleNamespace
from unittest.mock import MagicMock, patch
import pytest
from fastapi import HTTPException
from amodb.apps.tasks import work_router as work
from amodb.apps.tasks.models import TaskStatus

def actor(**changes):
    fields=dict(id="manager-a",amo_id="tenant-a",department_id="department-a",role="QUALITY_MANAGER",is_amo_admin=False,is_superuser=False,is_active=True)
    fields.update(changes)
    return SimpleNamespace(**fields)

@pytest.mark.parametrize("changes", [{"amo_id":"tenant-b"},{"department_id":"department-b"},{"is_active":False}])
def test_assignment_rejects_foreign_or_inactive_officer(changes):
    with pytest.raises(HTTPException) as e:work.assert_assignment_scope(actor(),actor(**changes))
    assert e.value.status_code==404

def test_assignment_accepts_same_department_officer():
    work.assert_assignment_scope(actor(),actor(id="officer-a",role="TECHNICIAN"))

@pytest.mark.parametrize("changes",[{"role":"TECHNICIAN"},{"department_id":None}])
def test_assignment_creation_requires_management_and_department(changes):
    assert not work.can_assign(actor(**changes))

def test_manager_can_assign():
    assert work.can_assign(actor())

def test_staff_work_not_gated_by_quality_module():
    assert not work.router.dependencies

def test_foreign_assignment_cannot_be_updated():
    db=MagicMock();db.query.return_value.filter.return_value.first.return_value=SimpleNamespace(owner_user_id="other",supervisor_user_id="someone-else")
    with pytest.raises(HTTPException) as e:work.progress("task-a",work.ProgressUpdate(status=TaskStatus.DONE),db,actor())
    assert e.value.status_code==404
    db.commit.assert_not_called()

def test_governed_source_tasks_cannot_be_closed_from_staff_work():
    db=MagicMock();db.query.return_value.filter.return_value.first.return_value=SimpleNamespace(owner_user_id="manager-a",supervisor_user_id="manager-b",entity_type="qms.car")
    with pytest.raises(HTTPException) as e:work.progress("task-a",work.ProgressUpdate(status=TaskStatus.DONE),db,actor())
    assert e.value.status_code==409
    db.commit.assert_not_called()

def test_officer_cannot_cancel_supervisors_assignment():
    db=MagicMock();db.query.return_value.filter.return_value.first.return_value=SimpleNamespace(owner_user_id="manager-a",supervisor_user_id="manager-b",entity_type="department_assignment")
    with pytest.raises(HTTPException) as e:work.progress("task-a",work.ProgressUpdate(status=TaskStatus.CANCELLED),db,actor())
    assert e.value.status_code==403
    db.commit.assert_not_called()

def test_team_read_filters_by_tenant_and_current_supervisor():
    db=MagicMock();query=db.query.return_value;query.filter.return_value=query;query.order_by.return_value=query;query.offset.return_value=query;query.limit.return_value=query;query.all.return_value=[];query.count.return_value=0
    work.work_tasks(view="team",state="open",limit=25,offset=0,db=db,current_user=actor())
    terms=query.filter.call_args_list[0].args
    sql=" ".join(str(t.compile(compile_kwargs={"literal_binds":True})) for t in terms)
    assert "tenant-a" in sql and "supervisor_user_id" in sql and "manager-a" in sql
    assert "owner_user_id" not in sql

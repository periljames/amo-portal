"""Create an isolated local acceptance tenant; never alter operational staff.

Run with the local development environment loaded. Credentials must be supplied
through GOVERNANCE_ACCEPTANCE_PASSWORD and are never printed or committed.
This fixture intentionally does not send mail or create regulatory privileges.
"""
from datetime import datetime, timedelta, timezone
import os
from uuid import uuid4


def seed():
    if os.getenv("APP_ENV") != "development":
        raise RuntimeError("This fixture requires the explicit development environment")
    password = os.environ["GOVERNANCE_ACCEPTANCE_PASSWORD"]
    if len(password) < 16:
        raise ValueError("Use a fixture password of at least 16 characters")
    from amodb.main import app  # noqa: F401 — register the actual model graph
    from amodb.database import WriteSessionLocal
    from amodb.security import get_password_hash
    from amodb.apps.accounts import models as accounts, access_control
    from amodb.apps.accounts.authority_models import DecisionAuthority
    from amodb.apps.workforce import governance_models as org
    from amodb.apps.quality.tenant_security import set_postgres_tenant_context
    from amodb.apps.workflow.engine import publish_approval_policy
    from amodb.apps.audit.services import log_event
    now = datetime.now(timezone.utc)
    uid = lambda: str(uuid4())
    with WriteSessionLocal() as db:
        if db.query(accounts.AMO.id).filter(accounts.AMO.amo_code == "ORG-ACCEPTANCE").first():
            print("Acceptance tenant already exists; no records changed")
            return
        tenant = accounts.AMO(id=uid(), amo_code="ORG-ACCEPTANCE", login_slug="org-acceptance",
            name="LOCAL GOVERNANCE ACCEPTANCE — FICTITIOUS", country="KE", time_zone="Africa/Nairobi",
            is_active=True, is_demo=False)
        db.add(tenant)
        db.flush()
        set_postgres_tenant_context(db, amo_id=tenant.id, user_id="fixture-bootstrap")
        department = accounts.Department(id=uid(), amo_id=tenant.id, code="quality", name="Quality acceptance",
            default_route="/maintenance/org-acceptance/quality", is_active=True)
        db.add(department)
        sku = accounts.CatalogSKU(id=uid(), code="LOCAL-ORG-ACCEPTANCE", name="Local acceptance fixture",
            term=accounts.BillingTerm.MONTHLY, amount_cents=0, currency="USD", is_active=True)
        db.add(sku)
        db.flush()
        db.add(accounts.TenantLicense(id=uid(), amo_id=tenant.id, sku_id=sku.id,
            term=accounts.BillingTerm.MONTHLY, status=accounts.LicenseStatus.ACTIVE, is_read_only=False,
            current_period_start=now-timedelta(days=1), current_period_end=now+timedelta(days=30),
            notes="Isolated local governance acceptance; no billing or regulatory authority."))
        catalogue = access_control.ensure_capability_catalogue(db)
        root = org.WorkforceOrgUnit(id=uid(), amo_id=tenant.id, code="COMPANY", name="Acceptance company",
                                    unit_type="COMPANY")
        db.add(root)
        db.flush()
        team = org.WorkforceOrgUnit(id=uid(), amo_id=tenant.id, code="QUALITY", name="Acceptance Quality team",
            unit_type="DEPARTMENT", parent_id=root.id, legacy_department_id=department.id)
        db.add(team)
        db.flush()
        personas = {}
        for key, role, level, caps in (
            ("executive", "ACCOUNTABLE_EXECUTIVE", "EXECUTIVE", access_control.QUALITY_EXECUTIVE_CAPABILITIES),
            ("manager", "QUALITY_MANAGER", "MANAGER", access_control.QUALITY_MANAGER_CAPABILITIES),
            ("officer", "QUALITY_OFFICER", "STAFF", access_control.QUALITY_OFFICER_CAPABILITIES),
            ("admin", "QUALITY_OFFICER", "STAFF", access_control.QUALITY_OFFICER_CAPABILITIES),
        ):
            profile = accounts.AuthRoleDefinition(id=uid(), amo_id=tenant.id, code=f"TENANT:{tenant.id}:{key}",
                tenant_code=key.upper(), scope_type="TENANT", display_name=f"Acceptance {key}",
                base_role_key=role, is_active=True, is_system=False, is_regulated=False)
            db.add(profile)
            user = accounts.User(id=uid(), amo_id=tenant.id, department_id=department.id,
                staff_code=f"TEST-{key.upper()}", email=f"org-acceptance-{key}@example.com",
                first_name="Acceptance", last_name=key.title(), full_name=f"Acceptance {key.title()}",
                role=accounts.AccountRole(role), hashed_password=get_password_hash(password),
                is_active=True, is_superuser=False, is_amo_admin=key == "admin", is_system_account=False,
                must_change_password=False, password_changed_at=now)
            db.add(user)
            position = org.WorkforcePosition(id=uid(), amo_id=tenant.id, code=key.upper(),
                canonical_title=f"Acceptance {key.title()}", access_profile_id=profile.id,
                management_level=level, is_supervisory=level != "STAFF",
                reports_to_position_id=personas["executive"][1].id if key == "manager"
                    else personas["manager"][1].id if key in {"officer", "admin"} else None)
            db.add(position)
            placement = org.WorkforcePersonPlacement(id=uid(), amo_id=tenant.id, user_id=user.id,
                org_unit_id=root.id if key in {"executive", "manager"} else team.id,
                position_id=position.id, placement_type="PRIMARY", effective_from=now.date()-timedelta(days=1))
            db.add(placement)
            db.flush()
            codes = set(caps) | {"portal.quality.view", "portal.quality.manage"}
            for code in codes:
                cap = catalogue.get(code)
                if cap:
                    db.add(accounts.AuthRoleCapabilityBinding(id=uid(), role_id=profile.id,
                                                             capability_id=cap.id, constraints_json={}))
            db.add(accounts.AuthUserRoleAssignment(id=uid(), amo_id=tenant.id, user_id=user.id,
                role_id=profile.id, is_primary=True, valid_from=now-timedelta(days=1)))
            for code in set(caps) & access_control.PROTECTED_DECISION_CAPABILITIES:
                db.add(DecisionAuthority(id=uid(), amo_id=tenant.id, user_id=user.id,
                    placement_id=placement.id, capability=code, valid_from=now-timedelta(days=1),
                    valid_to=now+timedelta(days=30), delegable=True,
                    reason="Isolated fictitious local acceptance fixture", granted_by_user_id=user.id))
            personas[key] = (user, position)
        db.flush()
        publish_approval_policy(db, actor=personas["admin"][0], entity_type="AUDIT_PROGRAMME", definition={"stages": [
            {"key": "quality", "label": "Independent Quality review", "capability": "qms.audit.programme.quality_review",
             "routing": "POSITION", "position_id": personas["manager"][1].id},
            {"key": "executive", "label": "Final executive approval", "capability": "qms.audit.programme.approve",
             "routing": "POSITION", "position_id": personas["executive"][1].id},
        ]})
        log_event(db, amo_id=tenant.id, actor_user_id=personas["admin"][0].id,
            entity_type="acceptance.fixture", entity_id=tenant.id, action="CREATED",
            after={"purpose": "Local live portal verification", "fictitious": True}, critical=True)
        db.commit()
        print("Created isolated org-acceptance tenant with four fictitious personas")


def prepare_programme():
    """Complete only the explicitly named fictitious tenant's draft test data."""
    if os.getenv("APP_ENV") != "development":
        raise RuntimeError("This fixture requires development")
    from amodb.main import app  # noqa: F401
    from amodb.database import WriteSessionLocal
    from amodb.apps.accounts import models as accounts
    from amodb.apps.quality.audit_programme_models import QualityAuditProgramme, QualityAuditProgrammeItem, QualityAuditUniverseItem
    from amodb.apps.quality.tenant_security import set_postgres_tenant_context
    from amodb.apps.audit.services import log_event
    with WriteSessionLocal() as db:
        tenant = db.query(accounts.AMO).filter_by(amo_code="ORG-ACCEPTANCE", login_slug="org-acceptance",
            name="LOCAL GOVERNANCE ACCEPTANCE — FICTITIOUS").one()
        actor = db.query(accounts.User).filter_by(amo_id=tenant.id, email="org-acceptance-admin@example.com").one()
        set_postgres_tenant_context(db, amo_id=tenant.id, user_id=actor.id)
        programme = db.query(QualityAuditProgramme).filter_by(amo_id=tenant.id, programme_year=2026,
            programme_kind="INTERNAL", status="DRAFT").with_for_update(of=QualityAuditProgramme).one()
        template = next(item for item in programme.items if item.title == "LOCAL ACCEPTANCE — Governance routing")
        existing = {item.universe_item_id for item in programme.items}
        created = 0
        for area in db.query(QualityAuditUniverseItem).filter_by(amo_id=tenant.id, active=True).all():
            if area.id in existing:
                continue
            values = {column.name: getattr(template,column.name) for column in QualityAuditProgrammeItem.__table__.columns
                if column.name not in {"id","universe_item_id","title","scope","created_at","updated_at"}}
            db.add(QualityAuditProgrammeItem(id=str(uuid4()), universe_item_id=area.id,
                title="LOCAL ACCEPTANCE — " + area.display_label, scope=area.display_label, **values))
            created += 1
        db.flush()
        db.expire(programme, ["items"])
        log_event(db, amo_id=tenant.id, actor_user_id=actor.id, entity_type="acceptance.fixture",
            entity_id=programme.id, action="PREPARED", after={"programme_items_added":created},
            metadata={"fictitious":True,"operational_assurance":False})
        db.commit()
        print("Prepared fictitious programme requirements:", created)


if __name__ == "__main__":
    import sys
    if "--prepare-programme" in sys.argv:
        prepare_programme()
    else:
        seed()

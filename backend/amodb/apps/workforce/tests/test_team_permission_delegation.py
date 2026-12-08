from datetime import date,timedelta
from types import SimpleNamespace
import pytest
from fastapi import HTTPException
from amodb.apps.workforce import router,schemas,models


def setup(monkeypatch):
 actor=SimpleNamespace(id="manager",amo_id="tenant",department_id="engineering")
 target=SimpleNamespace(id="officer",department_id="engineering")
 monkeypatch.setattr(router,"_access_administrator",lambda *a:False)
 monkeypatch.setattr(router.services,"_require_user",lambda *a,**k:target)
 monkeypatch.setattr(router.permissions,"has_permission",lambda *a,**k:True)
 monkeypatch.setattr(router.permissions,"_default_scope_allows",lambda *a,**k:False)
 monkeypatch.setattr(router.permissions,"_active_grants",lambda *a,**k:[SimpleNamespace(effect=models.PermissionEffect.GRANT,effective_to=date.today()+timedelta(days=10))])
 return actor,target


def payload(**changes):
 return schemas.PermissionGrantCreate(**{"user_id":"officer","permission_code":"leave.review","department_id":"engineering","effective_to":date.today()+timedelta(days=5),**changes})


def test_manager_can_delegate_held_team_permission_with_bounded_dates(monkeypatch):
 actor,_=setup(monkeypatch)
 router._guard_team_grant(None,actor,payload())


@pytest.mark.parametrize("change",[{"department_id":None},{"department_id":"finance"},{"permission_code":"workforce.manage_contracts"},{"permission_code":"leave.approve"},{"effective_to":None},{"effective_to":date.today()+timedelta(days=20)}])
def test_manager_cannot_expand_scope_or_outlast_authority(monkeypatch,change):
 actor,_=setup(monkeypatch)
 with pytest.raises(HTTPException):router._guard_team_grant(None,actor,payload(**change))


def test_manager_cannot_delegate_to_self_or_foreign_department(monkeypatch):
 actor,target=setup(monkeypatch)
 target.id=actor.id
 with pytest.raises(HTTPException):router._guard_team_grant(None,actor,payload())
 target.id="officer";target.department_id="finance"
 with pytest.raises(HTTPException):router._guard_team_grant(None,actor,payload())


def test_manager_cannot_delegate_unheld_permission(monkeypatch):
 actor,_=setup(monkeypatch)
 monkeypatch.setattr(router.permissions,"has_permission",lambda *a,**k:False)
 with pytest.raises(HTTPException):router._guard_team_grant(None,actor,payload())

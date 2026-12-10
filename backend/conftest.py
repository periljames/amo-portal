from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

ROOT = Path(__file__).resolve().parent
sys.path.append(str(ROOT))

# The shared test harness intentionally uses an isolated in-memory database.
# Set the explicit test-only opt-in before importing amodb.database so runtime
# PostgreSQL enforcement remains unchanged outside pytest.
os.environ["APP_ENV"] = "test"
os.environ["ALLOW_SQLITE_FOR_TESTS"] = "1"
os.environ["DATABASE_URL"] = "sqlite+pysqlite:///:memory:"
os.environ["DATABASE_WRITE_URL"] = "sqlite+pysqlite:///:memory:"
os.environ["SECRET_KEY"] = "test-secret-key"
os.environ["AMODB_SKIP_MODEL_IMPORTS"] = "1"

from amodb.database import Base  # noqa: E402
from amodb.apps.accounts import models as account_models  # noqa: E402
from amodb.apps.foundations import models as foundations_models  # noqa: E402
from amodb.apps.crs import models as crs_models  # noqa: E402
from amodb.apps.fleet import models as fleet_models  # noqa: E402
from amodb.apps.work import models as work_models  # noqa: E402
from amodb.apps.reliability import models as reliability_models  # noqa: E402
from amodb.apps.audit import models as audit_models  # noqa: E402
from amodb.apps.tasks import models as task_models  # noqa: E402
from amodb.apps.quality import models as quality_models  # noqa: E402
from amodb.apps.quality import car_rca_models as quality_car_rca_models  # noqa: E402
from amodb.apps.quality import assurance_case_models as quality_assurance_models  # noqa: E402
from amodb.apps.quality import people_models as quality_people_models  # noqa: E402
from amodb.apps.quality import people_authorization_models as quality_people_authorization_models  # noqa: E402
from amodb.apps.notifications import models as notification_models  # noqa: E402
from amodb.apps.integrations import models as integration_models  # noqa: E402
from amodb.apps.maintenance_program import models as maintenance_program_models  # noqa: E402
from amodb.apps.realtime import models as realtime_models  # noqa: E402
from amodb.apps.rostering import models as rostering_models  # noqa: E402
from amodb.apps.manuals import models as manuals_models  # noqa: E402
from amodb.apps.platform import saas_models as platform_saas_models  # noqa: E402
from amodb.apps.workforce import models as workforce_models  # noqa: E402
from amodb.apps.workforce import governance_models as workforce_governance_models  # noqa: E402
from amodb.apps.workflow import models as workflow_models  # noqa: E402


@pytest.fixture()
def db_session():
    engine = create_engine("sqlite+pysqlite:///:memory:")
    Base.metadata.create_all(
        bind=engine,
        tables=[
            account_models.AMO.__table__,
            account_models.AMOAsset.__table__,
            account_models.Department.__table__,
            account_models.User.__table__,
            account_models.AuthCapabilityDefinition.__table__,
            account_models.AuthRoleDefinition.__table__,
            account_models.AuthRoleCapabilityBinding.__table__,
            account_models.AuthUserRoleAssignment.__table__,
            account_models.IdempotencyKey.__table__,
            account_models.UserActiveContext.__table__,
            account_models.AuthorisationType.__table__,
            account_models.UserAuthorisation.__table__,
            account_models.AccountSecurityEvent.__table__,
            account_models.PortalAuthSession.__table__,
            foundations_models.BaseStation.__table__,
            crs_models.CRS.__table__,
            crs_models.CRSSignoff.__table__,
            fleet_models.Aircraft.__table__,
            fleet_models.AircraftComponent.__table__,
            fleet_models.AircraftDocument.__table__,
            fleet_models.AircraftUsage.__table__,
            fleet_models.AircraftConfigurationEvent.__table__,
            fleet_models.DefectReport.__table__,
            fleet_models.MaintenanceProgramItem.__table__,
            fleet_models.MaintenanceStatus.__table__,
            work_models.WorkOrder.__table__,
            work_models.TaskCard.__table__,
            work_models.TaskAssignment.__table__,
            work_models.WorkLogEntry.__table__,
            work_models.TaskStep.__table__,
            work_models.TaskStepExecution.__table__,
            work_models.InspectorSignOff.__table__,
            maintenance_program_models.AmpProgramItem.__table__,
            maintenance_program_models.AmpAircraftProgramItem.__table__,
            reliability_models.PartMovementLedger.__table__,
            reliability_models.RemovalEvent.__table__,
            audit_models.AuditEvent.__table__,
            task_models.Task.__table__,
            quality_models.QMSDocument.__table__,
            quality_models.QMSDocumentRevision.__table__,
            quality_models.QMSDocumentDistribution.__table__,
            quality_models.QMSManualChangeRequest.__table__,
            quality_models.QMSAuditScope.__table__,
            quality_models.QMSAuditReferenceCounter.__table__,
            quality_models.QMSAuditSchedule.__table__,
            quality_models.QMSAudit.__table__,
            quality_models.QMSAuditFinding.__table__,
            quality_models.QMSCorrectiveAction.__table__,
            quality_models.CorrectiveActionRequest.__table__,
            quality_models.CARActionLog.__table__,
            quality_models.CARResponse.__table__,
            quality_models.CARAttachment.__table__,
            quality_car_rca_models.QualityCarRcaDocument.__table__,
            quality_car_rca_models.QualityCarRcaRevision.__table__,
            quality_car_rca_models.QualityCarRcaAction.__table__,
            quality_car_rca_models.QualityCarRcaMutation.__table__,
            quality_car_rca_models.QualityCarRcaActionEvent.__table__,
            quality_car_rca_models.QualityCarRcaParetoSnapshot.__table__,
            quality_car_rca_models.QualityCarRcaRollout.__table__,
            quality_car_rca_models.QualityCarResponseRetainedRevision.__table__,
            quality_car_rca_models.QualityCarInviteAccessControl.__table__,
            quality_assurance_models.QualityAssuranceCase.__table__,
            quality_assurance_models.QualityEffectivenessPlan.__table__,
            quality_models.QMSNotification.__table__,
            quality_models.QualityTenantWorkflowSettings.__table__,
            quality_people_models.QualityPrivilegeRule.__table__,
            quality_people_models.QualityPrivilege.__table__,
            quality_people_models.QualityPrivilegeDecision.__table__,
            quality_people_models.QualityIndependenceDeclaration.__table__,
            quality_people_authorization_models.QualityAppointment.__table__,
            quality_people_authorization_models.QualityAuthorizationCase.__table__,
            quality_people_authorization_models.QualityAuthorizationCaseEvent.__table__,
            quality_people_authorization_models.QualityAuthorizationEvidence.__table__,
            quality_people_authorization_models.QualityAuthorizationReview.__table__,
            quality_people_authorization_models.QualityControlledExemption.__table__,
            notification_models.EmailLog.__table__,
            integration_models.IntegrationConfig.__table__,
            integration_models.IntegrationOutboundEvent.__table__,
            integration_models.IntegrationInboundEvent.__table__,
            realtime_models.ChatThread.__table__,
            realtime_models.ChatThreadMember.__table__,
            realtime_models.ChatMessage.__table__,
            realtime_models.MessageReceipt.__table__,
            realtime_models.PortalNotification.__table__,
            realtime_models.NotificationPreference.__table__,
            realtime_models.NotificationTenantPreference.__table__,
            realtime_models.Prompt.__table__,
            realtime_models.PromptDelivery.__table__,
            realtime_models.PresenceState.__table__,
            realtime_models.RealtimeOutbox.__table__,
            realtime_models.RealtimeConnectToken.__table__,
            manuals_models.Tenant.__table__,
            manuals_models.Manual.__table__,
            manuals_models.ManualRevision.__table__,
            manuals_models.ManualSection.__table__,
            manuals_models.ManualBlock.__table__,
            manuals_models.DocumentVersion.__table__,
            manuals_models.DocumentSection.__table__,
            manuals_models.RevisionDiffIndex.__table__,
            manuals_models.Acknowledgement.__table__,
            manuals_models.PrintExport.__table__,
            manuals_models.PrintLog.__table__,
            manuals_models.ManualAuditLog.__table__,
            manuals_models.RegulationCatalog.__table__,
            manuals_models.RegulationRequirement.__table__,
            manuals_models.ManualRequirementLink.__table__,
            manuals_models.ManualAIHookEvent.__table__,
            platform_saas_models.SaaSJob.__table__,
            platform_saas_models.SaaSJobEvent.__table__,
            workforce_governance_models.WorkforceTopologyHistory.__table__,
            workforce_governance_models.WorkforceOrgUnit.__table__,
            workforce_governance_models.WorkforceJobFamily.__table__,
            workforce_governance_models.WorkforceGrade.__table__,
            workforce_governance_models.WorkforcePosition.__table__,
            workforce_governance_models.WorkforcePersonPlacement.__table__,
            workforce_governance_models.WorkforceOffboardingPlan.__table__,
            workflow_models.WorkflowPolicy.__table__,
            workflow_models.ApprovalInstance.__table__,
            workflow_models.ApprovalAssignment.__table__,
            workflow_models.ApprovalDecision.__table__,
        ],
    )
    TestingSession = sessionmaker(
        bind=engine,
        autoflush=False,
        autocommit=False,
        expire_on_commit=False,
    )
    session = TestingSession()
    try:
        yield session
    finally:
        session.close()

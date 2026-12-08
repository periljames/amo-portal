from amodb.apps.accounts import access_control


def test_quality_support_has_same_qms_operations_as_officer():
    def grants(role,level):
        return {code for code in access_control._workflow_capabilities_for_profile(profile_code=role,base_role_key=role,module_permissions={"quality":level}) if code.startswith("qms.")}
    assert grants("QUALITY_SUPPORT_OFFICER","manage")==grants("QUALITY_OFFICER","manage")
    assert "qms.audit.execute" in grants("QUALITY_SUPPORT_OFFICER","manage")
    assert "qms.authorization.approve" not in grants("QUALITY_SUPPORT_OFFICER","manage")
    assert "qms.audit.execute" not in grants("QUALITY_SUPPORT_OFFICER","view")


def test_default_support_profile_opens_quality_operations():
    profile=access_control.TEMPLATES_BY_CODE["QUALITY_SUPPORT_OFFICER"]
    assert profile["modules"]["quality"]=="manage"

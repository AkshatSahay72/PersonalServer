from scripts.adb_remote import _merge_accessibility_services, ACC_CANONICAL


def test_merge_accessibility_preserves_other_and_deduplicates():
    # Null / empty adds canonical once
    merged, changed = _merge_accessibility_services("null")
    assert merged == ACC_CANONICAL
    assert changed is True

    # Already has both short and canonical -> collapses to single canonical
    dup = f"com.other/.Svc:{ACC_CANONICAL}:com.personalserver.bridge/.TailscaleAccessibilityService"
    merged, changed = _merge_accessibility_services(dup)
    assert merged == f"com.other/.Svc:{ACC_CANONICAL}"
    assert changed is True

    # Already clean -> no change reported
    clean = f"com.other/.Svc:{ACC_CANONICAL}"
    merged, changed = _merge_accessibility_services(clean)
    assert merged == clean
    assert changed is False

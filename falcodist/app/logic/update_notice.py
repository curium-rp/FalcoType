"""Startup update notice: GitHub's latest release against APP_VERSION.

Tags may be written any way that leads with dotted numbers ("v1.4", "v-2.2");
only those numbers are compared. Checked on each startup so a newer release
briefly appears in the UI and fades out. Offline, rate-limited or no release yet: None.
"""

from .updater import _shared as _app_updater, updater

_numbers = _app_updater.parse_version_numbers


def pending_notice():
    """Return the latest newer release to announce (with .zip metadata), or None."""
    return updater.check_notice(timeout=5.0)

"""Use LocalReader's downloader with FalcoType's model directory."""

from pathlib import Path
from .reader_paths import load_reader_module

# Separate globals avoid changing the reader's model directory in the same process.
_shared = load_reader_module(__name__ + "._shared", "downloader")
_shared.MODELS_DIR = Path(__file__).resolve().parent.parent / "models"

MODELS_DIR = _shared.MODELS_DIR
ModelBundle = _shared.ModelBundle
MODEL_CATALOG = _shared.MODEL_CATALOG
get_bundle = _shared.get_bundle
resolve_bundle_paths = _shared.resolve_bundle_paths
get_default_installed_bundle_id = _shared.get_default_installed_bundle_id
get_catalog_summary = _shared.get_catalog_summary
delete_bundle_files = _shared.delete_bundle_files
download_kokoro_model = _shared.download_kokoro_model
download_model_bundle = _shared.download_model_bundle
check_model_exists = _shared.check_model_exists
get_available_models = _shared.get_available_models
classify_network_error = _shared.classify_network_error

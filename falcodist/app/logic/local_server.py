"""Use the reader's loopback/socket helpers without importing its app state."""

from .reader_paths import load_reader_module

_shared = load_reader_module(__name__ + "._shared", "local_server")

pick_host = _shared.pick_host
bind_server_socket = _shared.bind_server_socket
server_url = _shared.server_url

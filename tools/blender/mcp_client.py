"""
Tiny client for the Blender MCP add-on's socket server (default localhost:9876).
Lets scripts run inside the user's live Blender session:

  python tools/blender/mcp_client.py info
  python tools/blender/mcp_client.py exec path/to/script.py [NAME=value ...]
      runs the file's code in Blender; NAME=value pairs are set as globals first
      (e.g. PHASE=preview for tools/blender/character.py)
"""
import json
import socket
import sys


def call(cmd_type, params=None, host='localhost', port=9876, timeout=600):
    with socket.create_connection((host, port), timeout=timeout) as s:
        s.sendall(json.dumps({'type': cmd_type, 'params': params or {}}).encode('utf-8'))
        buf = b''
        while True:
            chunk = s.recv(65536)
            if not chunk:
                break
            buf += chunk
            try:
                return json.loads(buf.decode('utf-8'))
            except json.JSONDecodeError:
                continue
    return json.loads(buf.decode('utf-8'))


if __name__ == '__main__':
    if sys.argv[1] == 'info':
        print(json.dumps(call('get_scene_info'), indent=1)[:3000])
    elif sys.argv[1] == 'exec':
        code = open(sys.argv[2], encoding='utf-8').read()
        pre = ''.join(f'{k}={v!r}\n' for k, v in (a.split('=', 1) for a in sys.argv[3:]))
        code = pre + code
        res = call('execute_code', {'code': code})
        r = res.get('result', res)
        print(r.get('result', r) if isinstance(r, dict) else r)
        if res.get('status') == 'error':
            sys.exit(1)

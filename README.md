# edge-node-svc

Lightweight Node edge service.

## Endpoints

| Path | Description |
| --- | --- |
| `/` | plain text `ok` |
| `/health` | JSON status |
| `/sub` | base64-encoded subscription |
| `/sub/raw` | plain subscription |
| `/qr?u=URL` | subscription QR code PNG |
| `/ws` | WebSocket relay (VLESS framing) |

## Environment variables

| Name | Default | Description |
| --- | --- | --- |
| `PORT` | `8080` | listen port |
| `UUID` | built-in | node UUID |
| `SUB_NODES` | empty | `name\|host:port;name\|host:port` |

When `SUB_NODES` is empty, the service derives a single node from the request `Host` header.

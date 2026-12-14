# edge-node-svc

Node edge service.

## Endpoints

| Path | Description |
| --- | --- |
| `/` | plain text `ok` |
| `/health` | JSON status |
| `/sub` | base64 subscription |
| `/sub/raw` | plain subscription |
| `/qr?u=URL` | QR code PNG |
| `/ws` | websocket relay |

## Env

| Name | Default | Description |
| --- | --- | --- |
| `PORT` | `8080` | listen port |
| `UUID` | built-in | node uuid |
| `SUB_NODES` | empty | `name\|host:port;name\|host:port` |

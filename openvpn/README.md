# OpenVPN configs (not committed)

Place your client profile here, for example:

- `client.ovpn`
- `auth.txt` (if your profile uses `auth-user-pass`)

Mount this folder into the `versogate-api` container at `/etc/openvpn/versogate/`.

Set `VERSOGATE_OPENVPN_CONFIG=client.ovpn` (default). For local dev without VPN, set `VERSOGATE_OPENVPN_SKIP=1`.

# OpenVPN configs (not committed)

Place your client profile here, for example:

- `client.ovpn`
- `auth.txt` (if your profile uses `auth-user-pass`)

Mount this folder into the `themisgate-api` container at `/etc/openvpn/themisgate/`.

Set `THEMISGATE_OPENVPN_CONFIG=client.ovpn` (default). For local dev without VPN, set `THEMISGATE_OPENVPN_SKIP=1`.

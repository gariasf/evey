# Reaching the backoffice and the terminal from outside the home without a VPN app

**Since 2026-12-09 Tailscale has not been used** ([ADR 0004](../adr/0004-the-server-runs-at-home-in-a-container.md), [#166](https://github.com/gariasf/evey/pull/166); line added 2026-12-20, [#169](https://github.com/gariasf/evey/issues/169)). This note predates that: "the Tailscale app the Umbrel already runs" and the quoted "reached over Tailscale only" were true when it was written. The findings stay as written.

Checked 2026-12-07; every reference was opened again on 2026-12-09, for M1's exit, and the claims corrected where they went beyond their source ([#130](https://github.com/gariasf/evey/issues/130)). Facts come from source read with `gh api` at `getumbrel/umbrel` `49652079`, `getumbrel/umbrel-apps` `8eaf37f0`, `tailscale/tailscale` `dcbe4b84`, `cloudflare/cloudflared` `050318ad`, `honojs/hono` `78e7667f` (4.13.23, the installed version), `espressif/arduino-esp32` at the 3.3.13 tag (`d5dda584`), `espressif/esp-idf` at `a45de8cc` (v5.5.6, the commit the core's libraries are built from) and the `sdkconfig` inside those prebuilt libraries; from Tailscale's, Cloudflare's, Let's Encrypt's, Node 24's, WebKit's, Chrome's, Apple's, Android's and Espressif's own documentation; from RFCs 5077, 5246, 6762, 8628, 8908 and 8910, draft-ietf-httpbis-rfc6265bis-22, W3C WebAuthn Level 3 and the Improv Wi-Fi spec; and from the source of other projects at the commits linked below. [umbrelOS host](umbrelos-host.md) is taken as established, and how the app runs today is read from [`docs/host.md`](../host.md) at `c12a8f2`. "Computed" marks arithmetic on sourced inputs, "measured" marks link-time flash sizes from compiling the current sketch with each method's calls added, and "my reading" marks interpretation. Nothing was run on an Umbrel, a phone or the terminal. Anything not confirmed from a primary source is marked UNVERIFIED and collected at the end.

**In short.** Two ways in need no forwarded port: Tailscale Funnel, inside the Tailscale app the Umbrel already runs, and Cloudflare Tunnel, through the `cloudflared` app. Funnel needs no domain and Tailscale cannot read the traffic, but it passes no identity, so the login is entirely the server's. Cloudflare Tunnel needs the owner's own domain and Cloudflare reads everything; in exchange Cloudflare Access can be the login, with sessions of at most one month. umbrelOS has no remote access of its own that fits. With a login of the server's own, a device stays in on a cookie that lasts at most 400 days from its last visit. Node and Hono cover a password, passkeys and an Access check with no new dependency; pairing a phone from a QR code on the terminal lacks only a QR encoder. The terminal can speak HTTPS on the stock core (TLS 1.2 only, about 54 KB of heap, no published handshake time for the ESP32-S3), and no ESP32 client surveyed keeps a home address and a remote one. Today's firmware would send the device token in clear to a stranger's host on another network, through its last-address fallback. For Wi-Fi in another household, a SoftAP with a web page is the only method that works from any phone with no app. A way in changes ADR 0004 ("never exposed to the public internet", "reached over Tailscale only"), and HTTPS on the terminal or setup from a phone changes ADR 0010 ("Plain HTTP on the home network only", "No captive portal and no BLE"), so those choices land as a new ADR.

## Ways in

| | Domain, and whose name is in the URL | Who terminates TLS | Cost and limits | On umbrelOS | Identity passed to the server |
|---|---|---|---|---|---|
| **Tailscale Funnel** | None needed. `https://<machine>.<tailnet-name>.ts.net`, and only that [TS-funnel]. Both names go into public Certificate Transparency logs [TS-https] | `tailscaled` on the Umbrel. The Funnel relay is a TCP proxy and "cannot decrypt" [TS-funnel] | All plans, still labelled beta. The Personal plan is free for up to 6 users, non-commercial [TS-pricing]. Ports 443, 8443 and 10000 only. "Non-configurable bandwidth limits", no figure given [TS-funnel] | In the Tailscale app's `tailscaled`, already in the host network [UA-tailscale]. The app's web UI has no Serve or Funnel control [TS-web], so it is one `tailscale funnel --bg 8023` in the app's terminal [U-terminal]. `--bg` resumes after a reboot [TS-cli], and the config is in `tailscaled`'s state under `${APP_DATA_DIR}/data` [TS-state], [TS-paths] | None. Funnel requests carry `Tailscale-Funnel-Request: ?1` and no user headers. Only tailnet traffic through Serve gets `Tailscale-User-Login` [TS-headers], [TS-serve] |
| **Cloudflare Tunnel** | A domain of the owner's, on Cloudflare, is required to publish [CF-start]. Quick Tunnels need none but give a `trycloudflare.com` name that changes on every start [CF-quick] | Cloudflare. It holds two connections, visitor to Cloudflare and Cloudflare to origin [CF-ssl], [CF-routing], so it can read everything | Tunnel is on all plans [CF-tunnel]. Free zone: 100 MB request body [CF-413], 125 s for the origin to answer [CF-conn]. Terms restrict video and a "disproportionate" share of large files [CF-terms]. Zero Trust asks for payment details even on Free [CF-zt]. A domain has a yearly fee | The `cloudflared` app: a web UI and a connector, its token in `${APP_DATA_DIR}/data`, `restart: on-failure` [UA-cloudflared]. Routes are kept at Cloudflare [CF-routing]. The connector is on the apps' Docker network [U-compose] with `host.docker.internal` mapped to the host [UA-cloudflared] | With Access in front, a signed `Cf-Access-Jwt-Assertion` header naming the user [CF-jwt]. Without Access, none |
| **umbrelOS itself** | Tor remote access gives a `.onion` name [U-tor-ui] | No TLS. UNVERIFIED how far Tor's own encryption reaches | Free | A per-app Tor sidecar forwards to the app gateway on the manifest port, only for apps with an `app_proxy` service [U-tor]. evey's app has none [EV-store] | None |

**Tailscale Funnel.** Funnel is allowed once per tailnet: MagicDNS, HTTPS certificates and a `funnel` node attribute, which the first `tailscale funnel` run offers to set up [TS-funnel]. The CLI proxies to `http://127.0.0.1:<port>` when given a port [TS-target], and the backoffice already listens on `127.0.0.1:8023` (`docs/host.md`), so the server's listeners stay as they are. Tailscale creates the Let's Encrypt certificate itself [TS-funnel], and `tailscaled` renews it when a TLS handshake fetches it close to expiry [TS-renew]. The phone needs no Tailscale client, because the URL is public. The name is Tailscale's, and a tailnet name can only take one of its two generated forms [TS-https].

**Cloudflare Tunnel.** The app's guide routes a hostname to `http://<umbrel-name>.local:<port>` or to a container name [RK-guide]. umbrelOS forwards the manifest port, 8023, from every interface but loopback to the backoffice [U-ingress], so the route would name that port; whether the forwarding covers the connector's Docker network is UNVERIFIED. The alternative is a listener on that network's gateway, `10.21.0.1` [U-env]. `cloudflared` itself can refuse requests with no valid Access token [CFD-access]. A new `cloudflared` arrives only when the owner presses Update on the app. Quick Tunnels are documented as for testing, with no uptime guarantee [CF-quick].

**Both fronts keep the home network path.** umbrelOS still forwards port 8023 on the home network to the same listener, with no login today (`docs/host.md`). A login added for the public way in therefore also meets devices at home, unless the server tells the two paths apart; Funnel marks its requests with `Tailscale-Funnel-Request` [TS-headers] (my reading). Both fronts keep their state in app data, which umbrelOS keeps across OS updates ([umbrelOS host](umbrelos-host.md)).

**umbrelOS itself.** The Tor toggle is still in Settings [U-tor-ui]. The script that adds the sidecar says host-network apps "must not get a tor_server sidecar" [U-tor], and evey's app is one [EV-store]. Nothing newer exists: umbreld calls its use of the Tailscale app "a temporary workaround because native remote access is not yet available" [U-native], and no release through 2.1.0-beta.3 announces one.

## Login for a public backoffice

Every candidate ends in a session cookie. The 6265bis draft says a browser should not keep a cookie more than 400 days [6265bis]; Chrome has capped at 400 days since M104 [Chrome]; Hono throws on a `Max-Age` above 400 days [H-cookie]. A cookie the server sets again on each visit therefore lasts until 400 days pass with no visit. Safari's 7-day cap covers storage written by script, not cookies set in an HTTP response from the site's own host [WebKit].

| | A new device costs | The session ends when | Needs from the server | Needs from the way in | A second person |
|---|---|---|---|---|---|
| **Password, long cookie** | Open the URL, type the password once | 400 days with no visit, or the browser's data is cleared | `scrypt`, `timingSafeEqual` and `randomBytes` from `node:crypto` [Node-crypto]; `hono/cookie` and `hono/csrf`; a sessions table in the store. Hono ships no rate limiter [H-middleware], so throttling attempts is ours | HTTPS, for a `Secure` cookie. Any way in | Shares the password, or gets their own |
| **Passkey** | Inside the same Apple or Google account, one biometric prompt, because passkeys sync [Apple], [Google]. Outside it, the phone holding the passkey signs in for a nearby device (the `hybrid` transport [WebAuthn]), or another login comes first | The passkey does not expire. The session is the cookie above; a lapse costs one touch | Challenge from `randomBytes`. `getPublicKey()` hands over the key as SPKI, so no CBOR parser, and `crypto.verify` takes the signature WebAuthn sends [WebAuthn], [Node-crypto]. Reading `authenticatorData` and checking origin, challenge and RP ID hash is ours. No library is required; one would be an ADR 0009 decision | A secure context, so HTTPS, and a stable RP ID [WebAuthn]. `ts.net` is a public suffix [PSL], so the RP ID includes the tailnet name. A new host name orphans every passkey | Registers their own after some first login |
| **Cloudflare Access** | Open the URL, type an email address, read a one-time PIN from the inbox (valid 10 minutes), type it [CF-otp] | At most one month: global, application and policy sessions all top out there [CF-session]. Each device repeats the PIN at least monthly | Nothing, if `cloudflared` enforces the token. To know who it is, verify the RS256 JWT against the team's key set, which rotates every 6 weeks [CF-jwt]; `verifyWithJwks` from `hono/jwt` does it [H-jwt] | Cloudflare Tunnel, the owner's domain, a Zero Trust organisation | Their email is added to the Access policy [CF-otp] |
| **QR on the terminal** | Bring up a pairing screen on the terminal, scan it with the phone's camera. Nothing typed | The cookie above. After a lapse the way back is the kitchen, so a phone that lapses away from home stays out | A one-time code from `randomBytes`, short-lived, stored hashed as device tokens are. A QR encoder for the 1-bit frame: Node has none [Node-index] and Hono has none, so it is our code or a new dependency (ADR 0009) | The QR holds the public URL, so the host name must be stable. HTTPS | Scans the same screen |

**QR pairing against RFC 8628.** The device authorization grant is for a device that cannot take typed input: it shows a code and a URL, optionally as a QR, the user logs in on a phone and approves, and the device polls for its token [RFC8628]. Here the roles are swapped. The screen with no keyboard is the party already trusted, by its device token, and the phone is the one asking; being able to read the terminal's screen is the proof. That removes the RFC's remote phishing (§5.4), since a request cannot start outside the kitchen, and sharpens its session spying (§5.5), since anyone who sees the screen gets in. Three things follow from the terminal as built: e-paper keeps showing a code after it has expired, so the server enforces expiry and single use; the frame with the code crosses the home network as plain HTTP (ADR 0010); and reaching the pairing screen needs a path on three keys. A variant with no QR encoder has the phone show a short code and the terminal show the same code with "press Next to let this phone in", which reopens §5.4 because anyone on the internet can cause that prompt.

**Two origins.** Cookies and passkeys bind to a host name, so a session or passkey made on the public URL does not carry to the Umbrel's home network address. A phone that uses the public URL at home too loses the backoffice when the home internet drops. At home umbrelOS puts HTTPS in front with a certificate from its own "Umbrel Local HTTPS CA" [U-ingress-ca], which a browser trusts only once that CA is installed on the device; without it every visit starts at a certificate warning. Passkeys need a secure context [WebAuthn], and the Secure Contexts spec counts any `https` origin as potentially trustworthy whatever its certificate [SecureContexts], so whether passkeys work past that warning is up to each browser (UNVERIFIED).

## The terminal over the internet

- **What the stock core has.** `NetworkClientSecure` drives Mbed TLS and "implements a superset" of `NetworkClient`'s interface, so the firmware's hand-built request could keep its shape [AE-ncs-readme]. `HTTPClient` sits on top and keeps connections alive by default [AE-http]. Mbed TLS is 3.6.7 with TLS 1.2 only, AES-GCM or CCM with ECDHE [LB-sdkconfig], [MBEDTLS]. Cloudflare's edge offers a matching suite at TLS 1.2 [CF-ciphers], and Go, which ends TLS for Funnel, defaults to a TLS 1.2 minimum [GO-tls]. The S3 accelerates AES, SHA and RSA but has no ECC accelerator, so ECDHE and ECDSA run in software [IDF-soc-caps]. `NetworkClientSecure`'s handshake timeout defaults to 120 s [AE-ncs], against the firmware's 1 s connect and 3 s reply.
- **Time per press.** Plain HTTP at home is two round trips, TCP and the request, with the first byte at 10 ms (ADR 0010). A new TLS 1.2 connection is four [RFC5246], plus the key exchange, the server's signature and the chain. A resumed one is three with no public-key work [RFC5077]. A kept-alive one is one (all computed). Espressif publishes no client handshake time: its HTTPS server page says "initial session setup can take about two seconds" and later requests on the open socket "under 100 ms" [IDF-https]. TRMNL's firmware calls it a "~1.7 s software ECDHE handshake" per wake on an ESP32-C3, in a client that skips certificate verification [TR-resume], [TR-http]. Funnel adds work: `tailscaled` makes a P-384 key, and Let's Encrypt's default ECDSA chain sends three more P-384 certificates [TS-acme], [LE-chains].
- **Keep-alive.** The firmware sends `Connection: close` today. Cloudflare's keep-alive limit for an HTTP/1.1 client connection is 400 s, not configurable [CF-conn]; it does not say whether that counts from the last request (my reading: it does). The 30 s awake window fits inside that; a gap over 400 s inside the 10 min in-session window pays a new handshake. `tailscaled` sets no idle timeout on the server it runs per Funnel connection [TS-serve-src], [GO-http]. Deep sleep drops the connection (my reading), so each wake starts with a handshake.
- **Session resumption.** Mbed TLS has client tickets compiled in and `mbedtls_ssl_set_session` [LB-sdkconfig], [MBEDTLS]. `CONFIG_ESP_TLS_CLIENT_SESSION_TICKETS` is not set, so `esp-tls` and `esp_http_client` compile their session-reuse API out [IDF-esptls], and `NetworkClientSecure` never saves or sets a session [AE-ssl]. TRMNL subclasses it and keeps the serialized session in a 1,536-byte RTC buffer across deep sleep [TR-resume]. Mbed TLS warns that a saved session holds the master secret unprotected [MBEDTLS]. On Funnel, `tailscaled` builds a new TLS config per connection and Go keeps ticket keys in the config, so a ticket from one connection cannot open the next (my reading) [TS-serve-src], [GO-tls]. Cloudflare names session resumption at its edge but gives no ticket lifetime [CF-resume].
- **Roots.** The core links ESP-IDF's x509 bundle: the full Mozilla list, 146 roots as of 2025-02-25 [IDF-bundle], [IDF-cacrt]. `useBuiltinCACertBundle()` attaches it and `setCACert()` pins one PEM [AE-ncs]. The bundle changes only with new firmware [IDF-bundle], which today means USB. Cloudflare chooses a Universal certificate's CA among Let's Encrypt, Google Trust Services and SSL.com, rotates it, and says not to pin [CF-ca], [CF-pin]; all three's roots are in the bundle [IDF-cacrt]. Funnel's certificates are Let's Encrypt only [TS-https], so ISRG Root X1 (`notAfter` 2035-06-04) and X2 (2040-09-17) can be pinned [LE-pem], [LE-chains]. Certificate dates are not checked at all: `CONFIG_MBEDTLS_HAVE_TIME_DATE` is not set [LB-sdkconfig], [IDF-mbedtls-kconfig].
- **Memory.** Espressif measured 42,196 bytes of heap for an HTTPS request with its default buffers [IDF-mbedtls], a 16,384-byte input and a 4,096-byte output [IDF-mbedtls-kconfig]. The Arduino build sets both to 16,384, so about 54 KB (computed), from internal RAM: `CONFIG_MBEDTLS_INTERNAL_MEM_ALLOC=y` [LB-sdkconfig], [IDF-mem]. Dynamic buffers are requested by the lib-builder but dropped by Kconfig because DTLS is also on [LB-defconfig], [IDF-mbedtls-kconfig].
- **Authenticating the device.** Cloudflare Access service tokens are two headers, `CF-Access-Client-Id` and `CF-Access-Client-Secret`, accepted by a Service Auth policy, on the Free plan [CF-token], [CF-mtls]. A token lasts one year by default or `forever`, and rotation issues a new secret with a grace period [CF-token], [CF-token-create]. Access mTLS needs a paid Zero Trust plan [CF-mtls]. A Bypass policy on the terminal's path "does not enforce any Access security controls and requests are not logged" [CF-policies], [CF-paths], which leaves the device token as the only check. Funnel offers nothing at its edge [TS-funnel], [TS-serve], so the device token is the only check there too. Cloudflare's edge reads the token and every frame; the Funnel relay cannot.
- **Publishing the endpoint.** The terminal's endpoint is its own listener, port 8021 on the home network address (`docs/host.md`). The Funnel command and the tunnel route above carry the backoffice only. The terminal's needs a second public port, host name or path, or one listener serving both apps; how each front maps one was not read.
- **What a decision needs from the terminal.** Full and resumed handshake times against each front, key press to frame over a kept-alive connection from another network against 466 ms at home, free internal heap through a handshake, and deep sleep to first frame away from home with an mDNS miss.
- **What changes from ADR 0010.** The ADR rejected TLS as a handshake per reconnect and a certificate to rotate "for traffic that stays on the home network". Away, the token and frames holding the owner's plans cross another household's Wi-Fi and the public internet, and Funnel accepts nothing but TLS [TS-funnel]. The cost changes shape too: a root or a bundle kept current by USB instead of a certificate to rotate, and one handshake per wake if the connection is kept alive.

## Home first, internet second

None of the ESP32 clients read holds a home address and a remote one. Each stores a single server: TRMNL one API URL [TR-url]; WLED and Tasmota one MQTT host [WLED], [TASMOTA]; ESPHome one MQTT broker, and its native API has the server connect to the device [EH-mqtt], [EH-api]; OpenEPaperLink tags have no IP path (my reading) [OEPL]. Shelly documents a local RPC server and a separately enabled cloud connection, two channels and not a fallback [SHELLY]. Home Assistant's Android app does keep two: an internal URL used while the phone is on a listed home SSID (or on Ethernet or a VPN, where those options are set), otherwise the external one; for webhooks an ordered list of URLs; and, once the user turns insecure connections off, credentials over plain HTTP only on the home network [HA].

| Pattern | Seen in | Each wake at home | Each wake away | Stored on the terminal |
|---|---|---|---|---|
| Local first, remote on failure | Home Assistant's webhook list [HA] | As today: the mDNS query returns on the first answer [MDNS] | The 1 s mDNS timeout, then DNS, TCP and TLS | Today's settings plus a remote host, a root choice, and Access credentials if used |
| Chosen by SSID | Home Assistant's internal URL [HA] | As today | No wait: DNS, TCP and TLS | A list of networks, each marked home or away, plus the remote settings |
| One name, split-horizon DNS | Any single-address client | A DNS lookup, and TLS unless the scheme also differs | DNS, TCP and TLS | One name. The work moves to the home router's DNS and a certificate on the server |
| Always remote | TRMNL's default [TR-url] | DNS, TCP, TLS and internet round trips. No frames when the internet is down | The same | The public host only |

- **The last-address fallback leaks away from home.** After a failed mDNS lookup the firmware connects to the last address that answered and sends the device token in clear (`resolveServer` in `firmware/firmware.ino`). On another network that is whichever host holds that private address. A pattern that never tries the last address off the home network, such as choosing by SSID, does not have it.
- **Split-horizon limits.** A `.local` name cannot be the one name: it is "meaningful only on the link" [RFC6762]. With Cloudflare Tunnel the certificate lives at Cloudflare's edge, so a home answer for the public name reaches a server holding no certificate for it (my reading).
- **Always remote** gives up ADR 0004's reason for a home server: the terminal working when the internet is down.

## Wi-Fi setup in another household

Flash is not a constraint: the sketch is 1.20 MB of a 3.34 MB slot, and the largest addition is 0.33 MB (measured) [AE-part].

| Method | Phone needs | Steps | Firmware needs | In transit | Server and token too? |
|---|---|---|---|---|---|
| SoftAP captive portal | Any phone, no app. Both probe a network on joining: iOS shows its login page, Android a sign-in notification [APL-captive], [AND-captive] | Enter setup. Scan the panel's `WIFI:` QR [APL-qr], [AOSP-qr]. Pick the network on the page, type its password | Bundled `DNSServer` and `WebServer`, plus our own page [AE-portal]. +34 KB (measured) | WPA2 on the SoftAP when it has a password [AE-ap-h]; the QR carries it. The page is plain HTTP | Yes, as extra form fields, as WiFiManager's custom parameters and TRMNL's `api_url` do [WM], [TR-web] |
| BLE provisioning (`WiFiProv`) | Espressif's ESP BLE Provisioning app, iOS and Android [IDF-wprov] | Enter setup. In the app, scan the panel's QR (device name and proof of possession) [AE-prov-cpp]. Pick a network, type its password | Bundled `WiFiProv`, on NimBLE [AE-prov-h], [LB-sdkconfig]. +326 KB (measured). About 110 KB of RAM while it runs [IDF-prov] | Security 1: a Curve25519 exchange keyed with the proof of possession, AES-256-CTR [IDF-prov]. `WiFiProv`'s default argument resolves to Security 0, no encryption, on this build, so the call must name 1 or 2 [AE-prov-h] | The protocol has custom endpoints [NP], [IDF-wprov]. Whether Espressif's app can write to them is UNVERIFIED |
| Improv over BLE | Android: Chrome on an HTTPS page [IMP-index], [BCD-bt], [CHR-bt]. iOS: Safari has no Web Bluetooth [BCD-bt], so an app built on Improv's iOS SDK [IMP-ios] | Enter setup. Open the page, pick the terminal, press a key on it to authorize, enter the network | Bundled `BLE` library [AE-ble] plus Improv's packet format [IMP-cpp]. +245 KB (measured) | The spec defines none. The safeguard is the key press [IMP-ble] | No: Wi-Fi only. It returns a URL, which can open a page on the terminal for the rest [IMP-ble] |
| Our own lines over Web Serial | A USB-C cable and Chrome for Android 148 or later [BCD-serial]. Not iOS | Plug the phone into the terminal, open an HTTPS page [SERIAL-spec], pick the port, enter the network | Nothing: a page sends today's `wifi`, `server` and `token` commands | The cable | Yes, as today |
| Wi-Fi Easy Connect (DPP) | Android 10 or later, where the vendor built it in [AOSP-dpp], [IDF-dpp]. iOS: not among the accessory paths Apple lists [APL-tn3111] | On a phone already on the network: Wi-Fi settings, add a device, scan the panel's QR [IDF-dpp-ex]. Nothing typed | `CONFIG_ESP_WIFI_DPP_SUPPORT` is off in the prebuilt libraries [LB-sdkconfig], and `esp_supp_dpp_init` fails to link (measured). Needs the libraries rebuilt [AE-libbuilder] | A bootstrapping URI in the QR, then public-key cryptography and an encrypted channel [IDF-dpp], [AOSP-dpp] | No: Wi-Fi only [IDF-dpp-ex] |

**SoftAP captive portal.** The terminal starts an access point, answers every DNS query with its own address and redirects every HTTP request to its page; that interception is what the phones' probes detect [IDF-portal], [AE-portal]. The core can send DHCP option 114, but with an `http://` address [AE-ap], while RFC 8908 requires an `https` API [RFC8908], so the probes remain the working path (my reading); RFC 8910 says interception stays necessary for legacy clients [RFC8910]. The phone leaves its own Wi-Fi while on the SoftAP. WiFiManager (MIT) is the usual Arduino library and would be an added one; it keeps a single network [WM]. TRMNL does it in its own code, naming its `TRMNL` network on screen beside a fixed QR code to a help page, trmnl.com/setup [TR-captive-h], [TR-qr]. A QR generator is already in the prebuilt libraries (`espressif/qrcode`, +8 KB measured) [LB-zip], so the panel could show a `WIFI:` code with a password made per boot; the terminal would then draw pixels of its own, where ADR 0010 has the server render every one.

**BLE provisioning.** The phone stays on its own network [IDF-prov]. `WiFiProv::printQR` builds the payload the app scans [AE-prov-cpp]. The credentials land in the Wi-Fi driver's own storage as its single station configuration [NP], so the firmware would copy them into its settings. The example asks for an app partition above 1.4 MB [AE-prov-readme], which the current scheme has [AE-boards], [AE-part].

**Improv.** The standard stops at Wi-Fi: "It is not the goal to offer a way for devices to share data or control" [IMP-index]. Its optional authorization and `identify` command map onto a key and the buzzer [IMP-ble]. ESPHome's implementation calls Bluedroid [EH-ble-cpp], while the core's esp32s3 libraries ship NimBLE only [LB-sdkconfig], so its code does not transfer. Improv's serial variant is a second packet format on the USB port and also carries Wi-Fi only [IMP-serial].

**Web Serial.** A page in the backoffice could send the three commands `drive.py setup` sends today, with no firmware change, if it is served over HTTPS [SERIAL-spec]. Chrome's own page still calls Web Serial desktop-only [CHR-serial], against MDN's data [BCD-serial]. The terminal's USB port is a CH340 bridge (`docs/terminal-over-usb.md`); whether Chrome on Android opens one is UNVERIFIED.

**Wi-Fi Easy Connect.** ESP-IDF supports the enrollee role with the QR method and notes that "a display is required to display this QR Code" [IDF-dpp]. ESPHome ships it with the QR on a display, and switches the option on in its own ESP-IDF build [EH-wifi], [EH-wifi-py]. Here it means replacing the pinned prebuilt libraries with rebuilt ones [AE-libbuilder]. Each Android vendor supplies its own support [AOSP-dpp]; Espressif says "some Android smartphones" [IDF-dpp].

**Also in the core.** SmartConfig needs Espressif's EspTouch app on a phone joined to the target network on 2.4 GHz [IDF-sc-ex], [AE-sta]; its v2 adds AES and up to 64 bytes of custom data, of which the 43-character token leaves 21 (computed) [IDF-sc], [ET-v2], [IDF-sc-h]. WPS push button needs no phone, only a router with the button switched on [AE-wps], [IDF-wps]; Android deprecated WPS in 9 [AOSP-dpp]. They add 37 KB and 18 KB (measured).

**More than one network.** The firmware stores one SSID and password and overwrites them on `wifi`. `WiFiMulti` keeps its list in RAM only, pins the access point's BSSID and waits in the caller [AE-multi], all of which ADR 0010 rules out. TRMNL stores five networks in Preferences, tries the last used first, then scans and tries the rest [TR-captive-h], [TR-captive-cpp]. A list kept in Preferences, as TRMNL's is, avoids all three. A phone hotspot saved as one entry needs no setup in the other household; an iPhone 12 or later needs Maximize Compatibility on to offer 2.4 GHz [APL-hotspot], and the ESP32-S3 has no 5 GHz [IDF-soc].

**Entering setup.** WiFiManager opens its portal when no network is saved or the join fails [WM]. ESPHome starts the portal after a timeout without Wi-Fi [EH-wifi], [EH-portal]. TRMNL opens it when nothing is saved, when the key is held at power-on (on its XIAO ESP32-C3 build), or from an on-device menu [TR-captive-cpp], [TR-wake], [TR-menu]. Opening setup whenever Wi-Fi is missing would also open it during an outage at home, which ADR 0010's retry loop covers today (my reading).

## Options

**A. The way in.**

1. **None.** The backoffice answers on the home network only ([#128](https://github.com/gariasf/evey/issues/128)), and nothing below is built.
2. **Tailscale Funnel.** No domain, no new app, nothing readable by a third party. The name is Tailscale's, and the server's login is the only gate.
3. **Cloudflare Tunnel with Access off.** The host name is the owner's, so it survives a change of way in. Cloudflare reads the traffic, and the server's login is the only gate.
4. **Cloudflare Tunnel with Access.** A second gate with no code of ours. Costs a domain, payment details on file, and an emailed code per device every month at best.

**B. The login, for 2 or 3.**

1. **Password, rolling 400-day cookie.** No dependency. The server owns the whole login, throttling included.
2. **QR pairing on the terminal.** Nothing to type or remember, and a second person just scans. Costs a QR encoder and a pairing screen, and a lapsed phone waits until it is home.
3. **Passkeys, with 1 or 2 as the first login.** A lapse costs one touch. The RP ID ties every passkey to the host name.
4. **Two layered**, such as QR pairing at home and a password away. More code, no lockout away from home.

**C. The terminal away from home.**

1. **It stays home.** ADR 0010's transport stands.
2. **Through Cloudflare, with an Access service token on its route.** Two more secrets in its settings, the built-in bundle for trust, 400 s keep-alive.
3. **Through Cloudflare, with Access bypassed for its route.** The device token is the only check.
4. **Through Funnel.** TLS ends on the Umbrel, the device token is the only check, ISRG roots can be pinned, and on my reading each new connection is a full handshake against a P-384 chain.
5. **For 2 to 4, reuse:** (a) a handshake per wake and keep-alive within it; (b) also a saved session in RTC memory through a subclass, as TRMNL does, on Cloudflare only.
6. **For 2 to 4, trust:** (a) the built-in bundle; (b) pinned roots. Either changes only by USB flash until OTA exists.
7. **For 2 to 4, path:** (a) local first, remote on failure; (b) by SSID; (c) one name with split-horizon DNS; (d) always remote.

**D. Wi-Fi in another household.**

1. **A list of networks, the second entered at home over USB** as today: that household's, or a phone hotspot. No setup away from home.
2. **SoftAP portal in our own code**, with a `WIFI:` QR on the panel. Any phone, no app, and the form also takes the server and token.
3. **The same with WiFiManager.** Less code, one added library, one network unless the firmware keeps its own list.
4. **BLE provisioning with `WiFiProv`.** No added library, and encrypted when the call names Security 1; needs Espressif's app, and whether that app can carry the server and token is unverified.
5. **Improv over BLE.** An open standard with a web page as the client; Chrome on Android only, and unencrypted.
6. **Wi-Fi Easy Connect.** One scan, nothing typed; needs the core's libraries rebuilt, works on some Android phones only.
7. **A Web Serial page in the backoffice.** No firmware change; Chrome on Android and a cable, pending the CH340 check.

## References

[TS-funnel]: https://tailscale.com/docs/features/tailscale-funnel
[TS-serve]: https://tailscale.com/docs/features/tailscale-serve
[TS-cli]: https://tailscale.com/docs/reference/tailscale-cli/funnel
[TS-https]: https://tailscale.com/docs/how-to/set-up-https-certificates
[TS-pricing]: https://tailscale.com/pricing
[TS-headers]: https://github.com/tailscale/tailscale/blob/dcbe4b848c05bef8d16f1fe2e140247f3c444e7c/ipn/ipnlocal/serve.go#L1183-L1214
[TS-state]: https://github.com/tailscale/tailscale/blob/dcbe4b848c05bef8d16f1fe2e140247f3c444e7c/ipn/ipnlocal/serve.go#L396-L410 and https://github.com/tailscale/tailscale/blob/dcbe4b848c05bef8d16f1fe2e140247f3c444e7c/ipn/serve.go#L30-L34
[TS-target]: https://github.com/tailscale/tailscale/blob/dcbe4b848c05bef8d16f1fe2e140247f3c444e7c/ipn/serve.go#L774-L785 (the `http` default scheme is passed at https://github.com/tailscale/tailscale/blob/dcbe4b848c05bef8d16f1fe2e140247f3c444e7c/cmd/tailscale/cli/serve_v2.go#L1293)
[TS-paths]: https://github.com/tailscale/tailscale/blob/dcbe4b848c05bef8d16f1fe2e140247f3c444e7c/paths/paths_unix.go#L27-L29
[TS-web]: https://github.com/tailscale/tailscale/tree/dcbe4b848c05bef8d16f1fe2e140247f3c444e7c/client/web/src/components/views
[UA-tailscale]: https://github.com/getumbrel/umbrel-apps/blob/8eaf37f0988b43704a06bd393b706368dffbc3cd/tailscale/docker-compose.yml
[UA-cloudflared]: https://github.com/getumbrel/umbrel-apps/blob/8eaf37f0988b43704a06bd393b706368dffbc3cd/cloudflared/docker-compose.yml and https://github.com/getumbrel/umbrel-apps/blob/8eaf37f0988b43704a06bd393b706368dffbc3cd/cloudflared/umbrel-app.yml
[RK-guide]: https://github.com/Radiokot/umbrel-cloudflared/wiki/How-to-set-up-Cloudflare-Tunnel-on-your-Umbrel/d7b6925f0925a7fe148e7faa98075b1904b202ba
[U-terminal]: https://github.com/getumbrel/umbrel/blob/49652079d1312afec587e706bbaff319e9635851/packages/umbreld/source/modules/server/terminal-socket.ts#L40-L84
[U-tor]: https://github.com/getumbrel/umbrel/blob/49652079d1312afec587e706bbaff319e9635851/packages/umbreld/source/modules/apps/legacy-compat/app-script#L303 (target), #L474-L480 (which apps)
[U-tor-ui]: https://github.com/getumbrel/umbrel/blob/49652079d1312afec587e706bbaff319e9635851/packages/ui/src/routes/settings/mobile/tor.tsx
[U-native]: https://github.com/getumbrel/umbrel/blob/49652079d1312afec587e706bbaff319e9635851/packages/umbreld/source/modules/system/tailscale.ts#L44-L47
[U-env]: https://github.com/getumbrel/umbrel/blob/49652079d1312afec587e706bbaff319e9635851/packages/umbreld/source/modules/apps/legacy-compat/app-environment.ts#L27
[EV-store]: https://github.com/gariasf/umbrel-community-app-store/blob/a34eae1909c3973df530821ae9622b3ccb6c44b6/guillem-evey/docker-compose.yml
[U-ingress]: https://github.com/getumbrel/umbrel/blob/49652079d1312afec587e706bbaff319e9635851/packages/umbreld/source/modules/lan-ingress/lan-ingress.ts#L504 (the manifest port), #L891-L911 (forwarded to the app), #L1354-L1360 (the nftables rule)
[U-compose]: https://github.com/getumbrel/umbrel/blob/49652079d1312afec587e706bbaff319e9635851/packages/umbreld/source/modules/apps/legacy-compat/docker-compose.common.yml#L1-L4, added to every app by `app-script` #L415
[U-ingress-ca]: https://github.com/getumbrel/umbrel/blob/49652079d1312afec587e706bbaff319e9635851/packages/umbreld/source/modules/lan-ingress/lan-ingress.ts#L401-L406
[CF-tunnel]: https://developers.cloudflare.com/tunnel/
[CF-start]: https://developers.cloudflare.com/tunnel/get-started/
[CF-quick]: https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/ and https://github.com/cloudflare/cloudflared/blob/050318adcd6111da60cb7567bb70d267e53a3de1/cmd/cloudflared/tunnel/quick_tunnel.go#L26
[CF-routing]: https://developers.cloudflare.com/tunnel/concepts/routing/
[CF-ssl]: https://developers.cloudflare.com/ssl/origin-configuration/ssl-modes/
[CF-413]: https://developers.cloudflare.com/support/troubleshooting/http-status-codes/4xx-client-error/error-413/
[CF-conn]: https://developers.cloudflare.com/fundamentals/reference/connection-limits/
[CF-terms]: https://www.cloudflare.com/service-specific-terms-application-services/#content-delivery-network-free-pro-or-business
[CF-zt]: https://developers.cloudflare.com/cloudflare-one/setup/
[CF-jwt]: https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/
[CF-otp]: https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/one-time-pin/
[CF-session]: https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/session-management/
[CFD-access]: https://github.com/cloudflare/cloudflared/blob/050318adcd6111da60cb7567bb70d267e53a3de1/ingress/middleware/jwtvalidator.go#L55-L79 and https://github.com/cloudflare/cloudflared/blob/050318adcd6111da60cb7567bb70d267e53a3de1/config/configuration.go#L240-L251
[6265bis]: https://datatracker.ietf.org/doc/html/draft-ietf-httpbis-rfc6265bis-22#section-5.5 (in the RFC Editor queue, not yet an RFC)
[Chrome]: https://developer.chrome.com/blog/cookie-max-age-expires
[WebKit]: https://webkit.org/tracking-prevention/
[H-cookie]: https://github.com/honojs/hono/blob/78e7667fc4d10599b5bdcb513a9f8039fdb80be9/src/utils/cookie.ts#L208-L211
[H-middleware]: https://github.com/honojs/hono/tree/78e7667fc4d10599b5bdcb513a9f8039fdb80be9/src/middleware
[H-jwt]: https://github.com/honojs/hono/blob/78e7667fc4d10599b5bdcb513a9f8039fdb80be9/src/utils/jwt/jwt.ts#L216
[Node-crypto]: https://nodejs.org/docs/latest-v24.x/api/crypto.html (`crypto.scrypt`, `crypto.timingSafeEqual`, `crypto.verify` and its `dsaEncoding` option)
[Node-index]: https://nodejs.org/docs/latest-v24.x/api/index.html
[WebAuthn]: https://www.w3.org/TR/2026/REC-webauthn-3-20260825/
[SecureContexts]: https://www.w3.org/TR/2023/CRD-secure-contexts-20231110/
[PSL]: https://github.com/publicsuffix/list/blob/f28627ad3c98a51859b832beaf45185a3da651ff/public_suffix_list.dat#L16519-L16522
[Apple]: https://support.apple.com/en-us/102195
[Google]: https://developers.google.com/identity/passkeys/supported-environments
[RFC8628]: https://www.rfc-editor.org/rfc/rfc8628
[LB-defconfig]: https://github.com/espressif/esp32-arduino-lib-builder/blob/c26041da7e672c6984babbd76de855474283631c/configs/defconfig.common#L97-L132
[AE-ncs-readme]: https://github.com/espressif/arduino-esp32/blob/d5dda5840f16908e937f74377931f1f04e7cc346/libraries/NetworkClientSecure/README.md
[AE-ncs]: https://github.com/espressif/arduino-esp32/blob/d5dda5840f16908e937f74377931f1f04e7cc346/libraries/NetworkClientSecure/src/NetworkClientSecure.cpp#L353-L368 (bundle), #L41 (handshake timeout), and `NetworkClientSecure.h` #L71-L97
[AE-ssl]: https://github.com/espressif/arduino-esp32/blob/d5dda5840f16908e937f74377931f1f04e7cc346/libraries/NetworkClientSecure/src/ssl_client.cpp
[AE-http]: https://github.com/espressif/arduino-esp32/blob/d5dda5840f16908e937f74377931f1f04e7cc346/libraries/HTTPClient/src/HTTPClient.h#L298
[MBEDTLS]: https://github.com/espressif/mbedtls/blob/2b96dd8eebe880f304c69976b3c2fa0c5100cbb6/include/mbedtls/ssl.h#L3316-L3350 (set_session), #L3360-L3408 (saved sessions), #L4623-L4633 (tickets on by default); version 3.6.7 from `build_info.h` in the installed package
[MDNS]: https://github.com/espressif/esp-protocols/blob/587888b46aa6a6fd31d69144a6d36079b7adcbb0/components/mdns/mdns_querier.c#L915-L928
[IDF-mbedtls-kconfig]: https://github.com/espressif/esp-idf/blob/a45de8ccca14543ede6e6342f1e16931a9c601ac/components/mbedtls/Kconfig#L3-L33 (allocation), #L74-L105 (buffers), #L704-L718 (dates), #L938-L944 (tickets)
[IDF-esptls]: https://github.com/espressif/esp-idf/blob/a45de8ccca14543ede6e6342f1e16931a9c601ac/components/esp-tls/esp_tls.h#L828-L851, `components/esp-tls/Kconfig` #L35-L39 and `components/esp_http_client/include/esp_http_client.h` #L228-L230
[IDF-mem]: https://github.com/espressif/esp-idf/blob/a45de8ccca14543ede6e6342f1e16931a9c601ac/components/mbedtls/port/esp_mem.c#L16-L17
[IDF-mbedtls]: https://github.com/espressif/esp-idf/blob/a45de8ccca14543ede6e6342f1e16931a9c601ac/docs/en/api-reference/protocols/mbedtls.rst
[IDF-bundle]: https://github.com/espressif/esp-idf/blob/a45de8ccca14543ede6e6342f1e16931a9c601ac/docs/en/api-reference/protocols/esp_crt_bundle.rst
[IDF-cacrt]: https://github.com/espressif/esp-idf/blob/a45de8ccca14543ede6e6342f1e16931a9c601ac/components/mbedtls/esp_crt_bundle/cacrt_all.pem#L4
[IDF-https]: https://github.com/espressif/esp-idf/blob/a45de8ccca14543ede6e6342f1e16931a9c601ac/docs/en/api-reference/protocols/esp_https_server.rst#L47
[IDF-soc-caps]: https://github.com/espressif/esp-idf/blob/a45de8ccca14543ede6e6342f1e16931a9c601ac/components/soc/esp32s3/include/soc/soc_caps.h#L68-L72
[CF-ciphers]: https://github.com/cloudflare/cloudflare-docs/blob/b1dcac0e3e19359c2504f9efe7f72873e1f62712/src/content/docs/ssl/edge-certificates/additional-options/cipher-suites/supported-cipher-suites.mdx#L21
[CF-resume]: https://github.com/cloudflare/cloudflare-docs/blob/b1dcac0e3e19359c2504f9efe7f72873e1f62712/src/content/partials/bots/ja3-ja4-null.mdx
[CF-ca]: https://github.com/cloudflare/cloudflare-docs/blob/b1dcac0e3e19359c2504f9efe7f72873e1f62712/src/content/docs/ssl/reference/certificate-authorities.mdx
[CF-pin]: https://github.com/cloudflare/cloudflare-docs/blob/b1dcac0e3e19359c2504f9efe7f72873e1f62712/src/content/docs/ssl/reference/certificate-pinning.mdx
[CF-token]: https://github.com/cloudflare/cloudflare-docs/blob/b1dcac0e3e19359c2504f9efe7f72873e1f62712/src/content/docs/cloudflare-one/access-controls/service-credentials/service-tokens.mdx
[CF-token-create]: https://github.com/cloudflare/cloudflare-docs/blob/b1dcac0e3e19359c2504f9efe7f72873e1f62712/src/content/partials/cloudflare-one/access/create-service-token.mdx
[CF-mtls]: https://github.com/cloudflare/cloudflare-docs/blob/b1dcac0e3e19359c2504f9efe7f72873e1f62712/src/content/docs/cloudflare-one/access-controls/service-credentials/mutual-tls-authentication.mdx#L22-L25
[CF-policies]: https://github.com/cloudflare/cloudflare-docs/blob/b1dcac0e3e19359c2504f9efe7f72873e1f62712/src/content/docs/cloudflare-one/access-controls/policies/index.mdx#L55-L98
[CF-paths]: https://github.com/cloudflare/cloudflare-docs/blob/b1dcac0e3e19359c2504f9efe7f72873e1f62712/src/content/docs/cloudflare-one/access-controls/policies/app-paths.mdx
[TS-renew]: https://github.com/tailscale/tailscale/blob/dcbe4b848c05bef8d16f1fe2e140247f3c444e7c/feature/acme/cert.go#L128-L157 (renewal when fetched) and https://github.com/tailscale/tailscale/blob/dcbe4b848c05bef8d16f1fe2e140247f3c444e7c/ipn/ipnlocal/serve.go#L1576 (fetched per TLS handshake)
[TS-serve-src]: https://github.com/tailscale/tailscale/blob/dcbe4b848c05bef8d16f1fe2e140247f3c444e7c/ipn/ipnlocal/serve.go#L675-L689 (a server and TLS config per connection), #L1598-L1603
[TS-acme]: https://github.com/tailscale/tailscale/blob/dcbe4b848c05bef8d16f1fe2e140247f3c444e7c/feature/acme/cert.go#L694-L710
[GO-tls]: https://github.com/golang/go/blob/go1.27.4/src/crypto/tls/common.go#L749-L758 (ticket keys), #L796-L803 (minimum version)
[GO-http]: https://github.com/golang/go/blob/go1.27.4/src/net/http/server.go#L3111-L3115
[LE-chains]: https://github.com/letsencrypt/website/blob/9873173f554266d804e82a54cf13a474ae9de8f2/content/en/certificates.md
[LE-pem]: https://letsencrypt.org/certs/isrgrootx1.pem, https://letsencrypt.org/certs/isrg-root-x2.pem, https://letsencrypt.org/certs/gen-y/root-x2-by-x1.pem and https://letsencrypt.org/certs/gen-y/root-ye-by-x2.pem, dates read with `openssl x509 -enddate`
[RFC5246]: https://www.rfc-editor.org/rfc/rfc5246#section-7.3
[RFC5077]: https://www.rfc-editor.org/rfc/rfc5077#section-3.1
[RFC6762]: https://www.rfc-editor.org/rfc/rfc6762#section-3
[TR-resume]: https://github.com/usetrmnl/trmnl-firmware/blob/b208cf19abb6ebc704362c26c6c27d2793ab39fb/src/resumable_wifi_client_secure.h and `resumable_wifi_client_secure.cpp` beside it (added in https://github.com/usetrmnl/trmnl-firmware/pull/408)
[TR-http]: https://github.com/usetrmnl/trmnl-firmware/blob/b208cf19abb6ebc704362c26c6c27d2793ab39fb/lib/trmnl/include/http_client.h#L37-L44
[TR-url]: https://github.com/usetrmnl/trmnl-firmware/blob/b208cf19abb6ebc704362c26c6c27d2793ab39fb/src/display_session.cpp#L478 and `include/config.h` #L135
[HA]: https://github.com/home-assistant/android/blob/95efd601a25452f3fa00ca101f243763a56d8ebb/common/src/main/kotlin/io/homeassistant/companion/android/common/data/servers/ServerConnectionStateProviderImpl.kt#L48-L72 (home network), #L91-L119 (ordered URLs), #L138-L145 (credentials over HTTP), and `ServerConnectionStateProvider.kt` #L46-L67 (each URL tried in turn)
[WLED]: https://github.com/wled/WLED/blob/cb24c93a344bc3fbad58fdf9b0e1a72f213bea7e/wled00/mqtt.cpp#L199-L224
[TASMOTA]: https://github.com/arendst/Tasmota/blob/8d8d49560832af651003ab4f350397c21e615369/tasmota/tasmota_xdrv_driver/xdrv_02_9_mqtt.ino#L286
[EH-mqtt]: https://github.com/esphome/esphome-docs/blob/15a8c086a420969eab8c73282fd4f69ed39f3cf0/src/content/docs/components/mqtt.mdx#L34
[EH-api]: https://github.com/esphome/esphome-docs/blob/15a8c086a420969eab8c73282fd4f69ed39f3cf0/src/content/docs/components/api.mdx#L997
[OEPL]: https://github.com/OpenEPaperLink/OpenEPaperLink/blob/fb76dc8c19a1b76f7b09178312fb73d15008e8e0/README.md#L3-L5
[SHELLY]: https://shelly-api-docs.shelly.cloud/gen2/ComponentsAndServices/Cloud and https://shelly-api-docs.shelly.cloud/gen2/General/RPCChannels
[AE-boards]: https://github.com/espressif/arduino-esp32/blob/d5dda5840f16908e937f74377931f1f04e7cc346/boards.txt#L39991 (default), #L40068-L40070 (`default_8MB`)
[AE-part]: https://github.com/espressif/arduino-esp32/blob/d5dda5840f16908e937f74377931f1f04e7cc346/tools/partitions/default_8MB.csv
[AE-portal]: https://github.com/espressif/arduino-esp32/blob/d5dda5840f16908e937f74377931f1f04e7cc346/libraries/DNSServer/examples/CaptivePortal/CaptivePortal.ino
[AE-ap]: https://github.com/espressif/arduino-esp32/blob/d5dda5840f16908e937f74377931f1f04e7cc346/libraries/WiFi/src/AP.cpp#L316-L341
[AE-ap-h]: https://github.com/espressif/arduino-esp32/blob/d5dda5840f16908e937f74377931f1f04e7cc346/libraries/WiFi/src/WiFiAP.h#L33-L34
[AE-prov-h]: https://github.com/espressif/arduino-esp32/blob/d5dda5840f16908e937f74377931f1f04e7cc346/libraries/WiFiProv/src/WiFiProv.h#L48-L75
[AE-prov-cpp]: https://github.com/espressif/arduino-esp32/blob/d5dda5840f16908e937f74377931f1f04e7cc346/libraries/WiFiProv/src/WiFiProv.cpp#L198-L272
[AE-prov-readme]: https://github.com/espressif/arduino-esp32/blob/d5dda5840f16908e937f74377931f1f04e7cc346/libraries/WiFiProv/examples/WiFiProv/README.md and https://github.com/espressif/arduino-esp32/blob/d5dda5840f16908e937f74377931f1f04e7cc346/libraries/WiFiProv/examples/WiFiProv/ci.yml
[AE-ble]: https://github.com/espressif/arduino-esp32/blob/d5dda5840f16908e937f74377931f1f04e7cc346/libraries/BLE/README.md
[AE-sta]: https://github.com/espressif/arduino-esp32/blob/d5dda5840f16908e937f74377931f1f04e7cc346/libraries/WiFi/src/WiFiSTA.cpp#L432-L461
[AE-wps]: https://github.com/espressif/arduino-esp32/blob/d5dda5840f16908e937f74377931f1f04e7cc346/libraries/WiFi/examples/WPS/WPS.ino
[AE-multi]: https://github.com/espressif/arduino-esp32/blob/d5dda5840f16908e937f74377931f1f04e7cc346/libraries/WiFi/src/WiFiMulti.cpp#L176 (scan), #L336 (channel and BSSID), #L350 (wait); list at https://github.com/espressif/arduino-esp32/blob/d5dda5840f16908e937f74377931f1f04e7cc346/libraries/WiFi/src/WiFiMulti.h#L85
[AE-libbuilder]: https://github.com/espressif/arduino-esp32/blob/d5dda5840f16908e937f74377931f1f04e7cc346/docs/en/lib_builder.rst
[LB-zip]: https://github.com/espressif/esp32-arduino-lib-builder/releases/download/idf-release_v5.5/esp32-arduino-libs-idf-release_v5.5-a45de8cc-v1.zip (named in https://github.com/espressif/arduino-esp32/blob/d5dda5840f16908e937f74377931f1f04e7cc346/package/package_esp32_index.template.json#L56-L57; holds `esp32s3/lib/libespressif__qrcode.a`, `libsmartconfig.a`, `esp_wps.h`, `esp_dpp.h`, and `versions.txt` naming esp-idf `a45de8ccca1`)
[LB-sdkconfig]: https://github.com/espressif/esp32-arduino-lib-builder/releases/download/idf-release_v5.5/esp32-arduino-libs-idf-release_v5.5-a45de8cc-v1.zip (`esp32-arduino-libs/esp32s3/sdkconfig` in the archive, the same file the installed `esp32s3-libs` 3.3.13 package holds: `CONFIG_MBEDTLS_SSL_PROTO_TLS1_3`, `CONFIG_ESP_TLS_CLIENT_SESSION_TICKETS`, `CONFIG_MBEDTLS_HAVE_TIME_DATE`, `CONFIG_BT_BLUEDROID_ENABLED` and `CONFIG_ESP_WIFI_DPP_SUPPORT` not set; `CONFIG_MBEDTLS_CLIENT_SSL_SESSION_TICKETS`, `CONFIG_MBEDTLS_INTERNAL_MEM_ALLOC`, `CONFIG_BT_NIMBLE_ENABLED` and `CONFIG_ESP_PROTOCOMM_SUPPORT_SECURITY_VERSION_0` set)
[IDF-prov]: https://github.com/espressif/esp-idf/blob/a45de8ccca14543ede6e6342f1e16931a9c601ac/docs/en/api-reference/provisioning/provisioning.rst#L71-L85 (transports), #L138-L151 (security)
[IDF-wprov]: https://github.com/espressif/esp-idf/blob/a45de8ccca14543ede6e6342f1e16931a9c601ac/docs/en/api-reference/provisioning/wifi_provisioning.rst#L279-L286 (endpoints), #L315-L321 (apps)
[IDF-dpp]: https://github.com/espressif/esp-idf/blob/a45de8ccca14543ede6e6342f1e16931a9c601ac/docs/en/api-reference/network/esp_dpp.rst
[IDF-dpp-ex]: https://github.com/espressif/esp-idf/blob/a45de8ccca14543ede6e6342f1e16931a9c601ac/examples/wifi/wifi_easy_connect/dpp-enrollee/README.md and https://github.com/espressif/esp-idf/blob/a45de8ccca14543ede6e6342f1e16931a9c601ac/examples/wifi/wifi_easy_connect/dpp-enrollee/main/dpp_enrollee_main.c#L75-L95
[IDF-sc]: https://github.com/espressif/esp-idf/blob/a45de8ccca14543ede6e6342f1e16931a9c601ac/docs/en/api-reference/network/esp_smartconfig.rst
[IDF-sc-h]: https://github.com/espressif/esp-idf/blob/a45de8ccca14543ede6e6342f1e16931a9c601ac/components/esp_wifi/include/esp_smartconfig.h#L149
[IDF-sc-ex]: https://github.com/espressif/esp-idf/blob/a45de8ccca14543ede6e6342f1e16931a9c601ac/examples/wifi/smart_config/README.md
[IDF-wps]: https://github.com/espressif/esp-idf/blob/a45de8ccca14543ede6e6342f1e16931a9c601ac/examples/wifi/wps/README.md
[IDF-portal]: https://github.com/espressif/esp-idf/blob/a45de8ccca14543ede6e6342f1e16931a9c601ac/examples/protocols/http_server/captive_portal/README.md
[IDF-soc]: https://github.com/espressif/esp-idf/blob/a45de8ccca14543ede6e6342f1e16931a9c601ac/components/soc/esp32s3/include/soc/Kconfig.soc_caps.in (no `SOC_WIFI_SUPPORT_5G`; the esp32c5 file has it at #L1854)
[NP]: https://github.com/espressif/idf-extra-components/blob/8155da7a973af0f648d4e4736a7e84c0616dfcdb/network_provisioning/include/network_provisioning/manager.h#L527-L554 (endpoints) and https://github.com/espressif/idf-extra-components/blob/8155da7a973af0f648d4e4736a7e84c0616dfcdb/network_provisioning/src/manager.c#L1267-L1274 (storage)
[ET-v2]: https://github.com/EspressifApp/EsptouchForAndroid/blob/370face1de6f22bfd9fc70abfc9e31d13c228d56/esptouch-v2/README.md
[IMP-index]: https://github.com/improv-wifi/website/blob/2401323d9ce9a83a088bc6be0aff16303e982904/src/pages/index.mdx
[IMP-ble]: https://github.com/improv-wifi/website/blob/2401323d9ce9a83a088bc6be0aff16303e982904/src/pages/ble.md
[IMP-serial]: https://github.com/improv-wifi/website/blob/2401323d9ce9a83a088bc6be0aff16303e982904/src/pages/serial.md
[IMP-cpp]: https://github.com/improv-wifi/sdk-cpp/tree/8e87b560bd5dd7de296847538ea11edb70401d65/src
[IMP-ios]: https://github.com/improv-wifi/sdk-iOS/blob/937732ba42aeebfaf07434bd4e771fb7796e0489/README.md
[BCD-bt]: https://github.com/mdn/browser-compat-data/blob/d33c9d116bb128aca03bb61009d62f59906c4b3b/api/Bluetooth.json
[BCD-serial]: https://github.com/mdn/browser-compat-data/blob/d33c9d116bb128aca03bb61009d62f59906c4b3b/api/Serial.json
[SERIAL-spec]: https://serial.spec.whatwg.org/ (`[SecureContext]` on `navigator.serial`; read 2026-12-07)
[CHR-bt]: https://developer.chrome.com/docs/capabilities/bluetooth ("HTTPS only", "User gesture required"; read 2026-12-07)
[CHR-serial]: https://developer.chrome.com/docs/capabilities/serial (last updated 2020-08-12)
[AOSP-dpp]: https://source.android.com/docs/core/connect/wifi-easy-connect (read 2026-12-07)
[AOSP-qr]: https://android.googlesource.com/platform/packages/apps/Settings/+/0fb38ed81e9b49d5da4be8f50d9d69865c1192e8/src/com/android/settings/wifi/dpp/WifiQrCode.java
[AND-captive]: https://developer.android.com/about/versions/11/features/captive-portal
[APL-captive]: https://developer.apple.com/news/?id=q78sq5rv (2020-06-22; the page returned HTTP 500, read from the Internet Archive's copy)
[APL-qr]: https://developer.apple.com/videos/play/tech-talks/206/ (transcript)
[APL-tn3111]: https://developer.apple.com/documentation/technotes/tn3111-ios-wifi-api-overview (revised 2025-08-29)
[APL-hotspot]: https://support.apple.com/guide/security/wi-fi-security-with-apple-devices-secfd166f620/web (published 2024-12-19)
[RFC8908]: https://www.rfc-editor.org/rfc/rfc8908.txt (section 4)
[RFC8910]: https://www.rfc-editor.org/rfc/rfc8910.txt (section 2)
[WM]: https://github.com/tzapu/WiFiManager/blob/4131fe617d01d746677e8b909379597162c2ca58/README.md#L63-L70 (how it works), #L84 (multiple networks), #L208-L209 (password), #L268-L279 (on demand), #L292-L307 (custom parameters)
[EH-portal]: https://github.com/esphome/esphome-docs/blob/15a8c086a420969eab8c73282fd4f69ed39f3cf0/src/content/docs/components/captive_portal.mdx
[EH-wifi]: https://github.com/esphome/esphome-docs/blob/15a8c086a420969eab8c73282fd4f69ed39f3cf0/src/content/docs/components/wifi.mdx#L60-L61 (networks), #L89-L92 (`ap_timeout`), #L120-L124 (`fast_connect`), #L244-L259 and #L409-L427 (Easy Connect)
[EH-wifi-py]: https://github.com/esphome/esphome/blob/60c0bf8e8a33c81081206b3ca54eb3fdeeca183b/esphome/components/wifi/__init__.py#L960-L962
[EH-ble-cpp]: https://github.com/esphome/esphome/blob/60c0bf8e8a33c81081206b3ca54eb3fdeeca183b/esphome/components/esp32_ble_server/ble_server.cpp#L56
[TR-captive-h]: https://github.com/usetrmnl/trmnl-firmware/blob/b208cf19abb6ebc704362c26c6c27d2793ab39fb/lib/wificaptive/src/WifiCaptive.h#L18-L35
[TR-captive-cpp]: https://github.com/usetrmnl/trmnl-firmware/blob/b208cf19abb6ebc704362c26c6c27d2793ab39fb/lib/wificaptive/src/WifiCaptive.cpp#L463-L470 (when the portal opens), #L803-L843 (saved networks)
[TR-web]: https://github.com/usetrmnl/trmnl-firmware/blob/b208cf19abb6ebc704362c26c6c27d2793ab39fb/lib/wificaptive/src/WebServer.cpp#L120-L149, #L302-L304
[TR-wake]: https://github.com/usetrmnl/trmnl-firmware/blob/b208cf19abb6ebc704362c26c6c27d2793ab39fb/src/wake_init.cpp#L81-L84
[TR-menu]: https://github.com/usetrmnl/trmnl-firmware/blob/b208cf19abb6ebc704362c26c6c27d2793ab39fb/src/menu.cpp#L854-L857
[TR-qr]: https://github.com/usetrmnl/trmnl-firmware/blob/b208cf19abb6ebc704362c26c6c27d2793ab39fb/src/wifi_connect_qr.h and `src/message_screens.cpp` #L674-L690

## UNVERIFIED

- **Nothing was run.** Funnel in the Umbrel Tailscale app, the `cloudflared` app, every login flow, every handshake and every setup method are read from source and documentation, not observed. Every timing and heap figure is another party's, on other hardware, or computed. The flash figures are link-time sizes, not of a working setup flow.
- **Funnel on umbrelOS.** That port 443 does not collide with anything umbrelOS binds, and that the Funnel config survives a Tailscale app update, are inferred from where the state lives.
- **Funnel's limits.** Tailscale publishes no figure for bandwidth, body size, timeouts or the relay's idle limit.
- **Reaching the server from the `cloudflared` connector.** Whether umbrelOS's forwarding of port 8023 covers the apps' Docker network, and whether a listener on `10.21.0.1` is reachable as `host.docker.internal` and exists when the server starts at boot, were not checked.
- **Publishing the terminal's endpoint.** How Funnel or a tunnel route maps a second port, host name or path to the listener on 8021 was not read.
- **umbrelOS's local HTTPS.** Which browsers accept its CA once installed, how a phone installs it, and whether a browser offers passkeys past the certificate warning before it is installed, were not checked.
- **Cloudflare's prices and seats.** The Zero Trust Free seat count and domain prices were not found on a page opened.
- **Tor.** That a `.onion` name needs Tor Browser on the phone, and what an onion service encrypts end to end, were not read from Tor's documentation.
- **Cookie caps outside Chrome.** Whether Safari and Firefox apply the 400-day cap was not checked.
- **Passkeys across two people or two host names.** Sharing one passkey, and WebAuthn Related Origins as a way to change host name, were not checked.
- **Cloudflare Access with a Google or Apple sign-in** in place of the emailed PIN was not read.
- **QR pairing** is a design sketched from RFC 8628, not a specified or reviewed protocol.
- **Full handshake time on the ESP32-S3**, the cost of Funnel's P-384 chain in software, and which chain Cloudflare's edge presents for a given zone.
- **About 54 KB of heap per connection** is Espressif's figure plus the larger output buffer. Free internal heap on the terminal with Wi-Fi up was not measured, and pointing Mbed TLS at PSRAM was not tried.
- **Resumption from a subclass on core 3.3.13.** That TRMNL's approach compiles here, that the session fits RTC memory, and that Cloudflare's edge honours the ticket were not checked.
- **Funnel never resumes**, and **deep sleep drops the TCP connection**: read or assumed, not observed.
- **Let's Encrypt's chains.** When it stops serving cross-signs to ISRG Root X1 and X2 in its default chain, and whether `tailscaled` always takes that chain.
- **Split-horizon DNS on either front** was reasoned, not tried. Whether `tailscaled` answers for the `ts.net` name on the home network was not checked.
- **The last-address leak** is read from `firmware.ino`, not reproduced on a second network.
- **iOS and Easy Connect.** No Apple source says iOS can configure a device; its absence from TN3111 is not a statement. Which Android phones offer it was not found. The Wi-Fi Alliance's own pages could not be fetched.
- **Phone apps.** Whether Espressif's provisioning app writes to custom endpoints, and whether a general-purpose Improv app exists for iOS.
- **What phones show for a SoftAP with no internet** is inferred from Apple's 2020 article, Android's page and the examples' claims.
- **Chrome on Android and the CH340 bridge**, and Wi-Fi with BLE on the one radio during BLE setup.
- **The other household's router.** Whether it has WPS switched on and a 2.4 GHz network.

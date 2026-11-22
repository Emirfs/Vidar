# One always-on service, every interface is a client

All state and work (runs, ledger, autopilots, gateways) lives in a single local service. The desktop
app, the phone PWA and the chat gateways are clients of it, talking over WebSocket. The alternative,
a desktop app that owns its own processes like Tern or herdr, is simpler to start but loses runs when
the window closes, cannot run autopilots or answer Telegram while the app is closed, and would need a
rewrite to reach the phone. The cost is a second process to install and keep running.

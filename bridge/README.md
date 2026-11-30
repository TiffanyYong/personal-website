# Bridge table

Visit `/bridge/` on the published site. One player selects **Create table** and sends the generated link to their partner. The creator is South; the partner is North. East and West are computer players. **Practice solo** lets one person play South while a bot plays North.

The site is static. PeerJS 1.5.5 is loaded from unpkg and uses the free PeerServer Cloud for signaling. The game itself runs on South's device and state is sent over a WebRTC data connection. There is no account or database. Each browser receives only its own hand and any revealed dummy hand. A disconnected partner can reopen the same link while South keeps the tab open. The public PeerServer and direct WebRTC connection can fail on restrictive networks; a production service with guaranteed connectivity would need a signaling service and TURN relay.

The page supports a full four-seat auction, pass/double/redouble, follow-suit play, dummy control, trick taking, vulnerability, and duplicate scoring. North and South bid independently. When either declares, that declarer also plays dummy's cards. The computer players use a beginner heuristic: opening bids based on high-card points and suit length, basic support/competition bids, and the lowest card that wins a trick when an opponent is winning. These bot ideas are adapted from [kduffie/bridge-engine](https://github.com/kduffie/bridge-engine), an MIT licensed open source project. This is a casual bridge bot, not an expert bidding system or a double-dummy solver.

All code in this folder is MIT licensed. PeerJS is also MIT licensed and is loaded from its CDN rather than copied into this folder.

To preview locally, serve the repository root over HTTP (for example, `python3 -m http.server 8000`) and open `http://localhost:8000/bridge/`. Two-phone play requires that both phones reach the public website over HTTPS.

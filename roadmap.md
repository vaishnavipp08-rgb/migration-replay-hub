# Roadmap

- [ ] Live Dhan data (optional): needs the owner's Dhan client ID and PIN saved as secrets (`DHAN_CLIENT_ID`, `DHAN_PIN`), then a check of the TOTP login, quotes, option chain, margin and the instrument-list refresh against the real account. Until then Options and Strategy only work in the practice session.
- [ ] Live NSE research feeds (news, ban list, deals, insider, results): NSE may block requests from hosted servers; check on the published site.
- [ ] Existing history: import the owner's old `config.json`, `watchlist.json` and `journal.jsonl` if they want to keep them.
- [ ] Phone apps: the original Android and iPhone apps were not moved; decide whether to rebuild one as a phone app here.

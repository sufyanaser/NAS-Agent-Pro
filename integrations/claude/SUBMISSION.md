# Claude, Claude Desktop & Claude Code Official Integration Package

- **Product:** NAS Agent Pro (2NAS)
- **Publisher:** NAS CodeWorks
- **Version:** 0.4.1
- **Official Website:** https://agent.nascw.net
- **Remote MCP Endpoint:** https://agent.nascw.net/mcp
- **Icon / Favicon:** https://agent.nascw.net/icon.png (automatically picked up by Claude Connectors via host favicon)

## Supported Claude Surfaces
1. **Claude (claude.ai) & Claude Desktop (Remote MCP Connector):**
   - Settings → Connectors → Add custom connector
   - URL: `https://agent.nascw.net/mcp`
   - Complete OAuth 2.1 + PKCE authorization and approve the 8-character pairing code in NAS Agent Pro.
2. **Claude Code (CLI):**
   ```bash
   claude mcp add --transport http nas-agent-pro https://agent.nascw.net/mcp
   ```

## Directory Submission Status
- Live OAuth 2.1 + Remote MCP connector, favicon, privacy/terms/support URLs, and per-user device isolation are **ready**.
- **Owner Action Required for Anthropic Connectors Directory:** Submitting to Anthropic's official Connectors Directory requires signing in with the publisher's Anthropic account and accepting Anthropic's directory publisher terms. Users can connect immediately via Remote MCP (`https://agent.nascw.net/mcp`).

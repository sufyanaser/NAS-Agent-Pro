# ChatGPT Official Integration & OpenAI Directory Submission Package

- **Product:** NAS Agent Pro (2NAS)
- **Publisher:** NAS CodeWorks
- **Version:** 0.4.1
- **Official Website:** https://agent.nascw.net
- **MCP Endpoint:** https://agent.nascw.net/mcp
- **Activation Portal:** https://agent.nascw.net/activate
- **Downloads:** https://agent.nascw.net/downloads
- **Privacy Policy:** https://agent.nascw.net/privacy
- **Terms of Service:** https://agent.nascw.net/terms
- **Support:** https://agent.nascw.net/support
- **Icons:** https://agent.nascw.net/icon.png (PNG) / https://agent.nascw.net/icon.svg (SVG)

## Authentication (OAuth 2.1 + PKCE S256)
- Protected Resource Metadata: `https://agent.nascw.net/.well-known/oauth-protected-resource`
- Authorization Server Metadata: `https://agent.nascw.net/.well-known/oauth-authorization-server`
- Dynamic Client Registration: `https://agent.nascw.net/register`
- Authorization Endpoint: `https://agent.nascw.net/authorize`
- Token Endpoint: `https://agent.nascw.net/token`
- Allowed Redirect Hosts: `chatgpt.com`, `chat.openai.com`, `platform.openai.com`, `claude.ai`

## Local-Execution & Desktop-Only Eligibility Notice
NAS Agent Pro executes authorized actions on the user's own Windows or macOS machine via a local companion app. The Cloudflare Workers relay (`https://agent.nascw.net`) only authenticates OAuth 2.1 sessions and forwards TLS-encrypted MCP RPC frames to the user's paired device; it does not store user files and does not bypass OpenAI's local-execution / desktop-only review requirements.

## Submission Status
- Technical package, live OAuth 2.1 + MCP endpoint, branding assets, and policy URLs are **ready for OpenAI review**.
- **Owner Action Required for Public Directory Listing:** OpenAI Apps / Connectors Directory submission requires signing in with the publisher's OpenAI account, accepting OpenAI's Publisher Agreement, and completing OpenAI's review process. Until approved by OpenAI, users connect directly via ChatGPT Settings → Apps / Connectors → Add custom MCP server (`https://agent.nascw.net/mcp`).

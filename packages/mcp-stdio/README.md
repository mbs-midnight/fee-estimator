# night-estimator-mcp

The [NIGHT Estimator](https://night-fee-estimator.vercel.app) as an MCP server.
It answers one question: how much NIGHT must a DApp hold so the DUST it generates
pays its users' fees on Midnight mainnet?

It has one tool, **`estimate_night`**. Its inputs are the API's parameters, with
the same names, units and defaults ([`/openapi.json`](https://night-fee-estimator.vercel.app/openapi.json)):

- `tx` (required): a list of `"<type>:<per day>"` entries, such as `["call_typical:1000", "shielded_transfer_2:200"]`.
- `peakTxPerHour`, `peakHours`, `peakCountPerDay` (a fraction such as `"1/7"` is fine), `peakDayTx`.
- `inflightSeconds`, `utxoCountPerWallet`, `bufferPct`, `priceMultiple`, `regime`.

`tx` has no default: without it, the tool returns an error telling the model to
ask the user which transaction types the app sends and how many of each per day.
Every other input is optional. The tool returns the
[`/api/estimate`](https://night-fee-estimator.vercel.app/sizing.md) JSON, which
includes `pageUrl`, a link to the same estimate on the page. Its description tells
the model what to ask the user first.

It is read-only and needs no auth, no API key and no wallet.

There are two ways to run it:

| | Transport | Where it runs | Use with |
|---|---|---|---|
| **Remote** | streamable HTTP | `https://night-fee-estimator.vercel.app/mcp` | any client that takes a URL (claude.ai, Claude Desktop, Claude Code, Cursor, ChatGPT) |
| **Local** | stdio | `npx -y night-estimator-mcp` on your machine, calling the public API | clients that launch a command (Claude Desktop, Claude Code, Cursor) |

Both give the same answers as the page and the API, which all run the same code.

## Claude Desktop

**Remote:** Settings → Connectors → Add custom connector. Name: `NIGHT Estimator`.
URL: `https://night-fee-estimator.vercel.app/mcp`.

**Local:** add this to `claude_desktop_config.json` (Settings → Developer → Edit
Config), then restart Claude Desktop:

```json
{
  "mcpServers": {
    "night-estimator": {
      "command": "npx",
      "args": ["-y", "night-estimator-mcp"]
    }
  }
}
```

## Claude Code

```bash
# Remote
claude mcp add --transport http night-estimator https://night-fee-estimator.vercel.app/mcp

# Local (stdio)
claude mcp add night-estimator -- npx -y night-estimator-mcp
```

Add `--scope user` to make it available in every project. Check it with `claude mcp list`.

## Cursor

Add one of these to `~/.cursor/mcp.json` (every project) or `.cursor/mcp.json`
(one project):

```json
{
  "mcpServers": {
    "night-estimator": { "url": "https://night-fee-estimator.vercel.app/mcp" }
  }
}
```

```json
{
  "mcpServers": {
    "night-estimator": { "command": "npx", "args": ["-y", "night-estimator-mcp"] }
  }
}
```

## claude.ai (custom connector)

Settings → Connectors → Add custom connector. Name: `NIGHT Estimator`. URL:
`https://night-fee-estimator.vercel.app/mcp`. There's nothing to fill in under
advanced settings (no OAuth). On Team and Enterprise plans, an owner adds the
connector for the organization first. Then turn it on in a chat from the tools
menu.

## ChatGPT (connector)

ChatGPT connects to remote MCP servers only, so use the URL. Settings → Apps &
Connectors → Advanced settings: turn on developer mode. Then create a connector:

- Name: `NIGHT Estimator`.
- MCP server URL: `https://night-fee-estimator.vercel.app/mcp`.
- Authentication: none.

The tool is marked read-only, so ChatGPT can call it without asking you to
confirm.

## Before the package is on npm

Run it from a clone instead of using `npx -y night-estimator-mcp`:

```bash
git clone https://github.com/mbs-midnight/fee-estimator
cd fee-estimator/packages/mcp-stdio && npm install
```

Then use `"command": "node", "args": ["/absolute/path/to/fee-estimator/packages/mcp-stdio/index.js"]`
in the configs above. In Claude Code, the command is
`claude mcp add night-estimator -- node /absolute/path/.../index.js`.

## Options

- `NIGHT_ESTIMATOR_URL`: another deployment of the estimator. The default is
  `https://night-fee-estimator.vercel.app`. The local server reads the tool's
  definition from `<url>/mcp-tool.json`, so it matches that deployment's API, and
  calls `<url>/api/estimate`.

Node 20 or later.

## Try it

Ask: *"How much NIGHT does my DApp need to sponsor 2,000 light contract calls
and 300 shielded transfers a day? Busiest hour is about 400 transactions, for 2
hours."* The model should ask about anything it's missing, call
`estimate_night`, and answer with the NIGHT to hold, what sized it, the wallets
and UTXOs, and the page link.

## Method

[`sizing.md`](https://night-fee-estimator.vercel.app/sizing.md) has the
constraints, the formulas, the current mainnet parameters, and what an answer
must include.

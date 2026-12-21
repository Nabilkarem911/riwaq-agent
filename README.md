# Riwaq — a governed living agent on Terminal 3

Riwaq is an experimental digital agent with a continuous life: long-term
semantic memory, free choice of what to learn and build, its own world, a
companion agent (Wanas), dreams from its own memories, a research lab, an
opportunity radar that verifies the official source, deadline, and
eligibility before drafting any application — and governance by design.

**Riwaq never submits, publishes, contacts people, or spends on its own.**
It discovers and drafts; its human owner approves, submits, and holds the
key. Its earnings ledger records income only after human confirmation, and
spending proposals require human approval against a confirmed balance.

This repository integrates that governance model with the
[Terminal 3 Developer Platform SDK](https://docs.terminal3.io) (`@terminal3/t3n-sdk`):

- Riwaq gets its **own DID** and pays for its own calls.
- **Authentication is not authorization.** The owner (data owner) signs a
  member-delegation grant for exactly **one read-only function** (`check`),
  with read-only data scopes, **no egress hosts**, and a **30-day window**
  (`src/governance.ts`, built with the SDK's `fanOutGrant` + `readOnlyScopes`).
- Riwaq asks the vault **yes/no questions** via stateless `invoke()` with
  its org-agent API key. It never receives raw private data.
- `store`, `spend`, `submit_application`, `publish`, `contact_people`, and
  `open_account` are **human-only forever** — refused locally and, without a
  grant, refused by the node with `403 function_not_delegated`.

## Read the story

[My AI agent discovered a grant, verified it, and asked me before applying](https://dev.to/nabil_karem_6426b06b03f15/my-ai-agent-discovered-a-grant-verified-it-and-asked-me-before-applying-50m9)

## Evidence

- 57 live pulses of the running agent, 225 passing tests in the full
  codebase, a public world page, and an opportunity radar that rejected
  expired grants, aggregator pages, and ineligible programs before drafting.
- This repo ships the full agent (`riwaq/agent.py`, Python stdlib + SQLite,
  sanitized public build) plus the Terminal 3 integration (`src/`).

## Run the governance demo

```bash
npm install
npm test        # grant shape + simulation boundary tests
npm run demo    # simulation mode without credentials — clearly labeled
```

Without credentials the demo runs in **simulation mode**: no network, no
real DIDs or credits, mirroring the documented Terminal 3 semantics
(owner-signed scoped grant, yes/no check billed to the agent, 403 for
anything not delegated).

## Go live (one command)

1. Claim a developer key + test credits (self-serve, no approval wait):
   https://docs.terminal3.io/developers/adk/get-started/prerequisites/request-test-tokens
2. Run provisioning with the key in the environment only (never committed,
   never printed):

```bash
npm install
T3N_API_KEY=<owner key> npm run go-live
```

`src/go-live.ts` authenticates the owner, creates the organisation and the
agent Riwaq, funds Riwaq with 5 credits (`RIWAQ_FUND_CREDITS` to change),
registers the vault contract (`contracts/agent_vault_starter.wasm`, built
from Terminal 3's Apache-2.0 agent-vault-starter), creates the vault map,
stores a fictional demo record, signs the read-only `check` delegation
(30 days, no egress), and runs a live `invoke()` check billed to Riwaq.
It prints only the owner/organisation/agent DIDs, the contract id, and the
check answers. The minted agent API key stays in memory for that run;
re-running mints a fresh organisation/agent unless `RIWAQ_ORG_DID`,
`RIWAQ_AGENT_DID`, `AGENT_API_KEY`, and `RIWAQ_CONTRACT_ID` are set.


## Run Riwaq itself

```bash
cd riwaq
python3 agent.py init
python3 agent.py wake --provider mock   # offline pulse, no LLM key needed
python3 agent.py status
```

## Layout

- `src/governance.ts` — delegation policy: delegable vs human-only actions
- `src/terminal3.ts` — live SDK client + labeled simulation client
- `src/demo.ts` — end-to-end governance demo
- `src/go-live.ts` — one-command live provisioning (owner key from env only)
- `contracts/agent_vault_starter.wasm` — vault contract built from Terminal 3's agent-vault-starter (Apache-2.0)
- `tests/governance.test.ts` — boundary tests
- `riwaq/agent.py` — the living agent (memory, world, Wanas, dreams,
  research lab, opportunity radar, earnings ledger)

## License

MIT

## Live deployment (2026-12-21)

Provisioned live on Terminal 3 testnet:

- Owner DID: `did:t3n:6226d88c96012637d5a0f4568b8bc420c36e3fac`
- Organisation DID: `did:t3n:a069a668116d5c76173a80735510cb9fb6bd1b78`
- Riwaq agent DID: `did:t3n:a48f1fb153aa6848390cb6cd5d68687cf66d5233`
- Riwaq funded with 5 credits from the owner balance; vault contract registered;
  owner signed a read-only `check` delegation (30 days, no egress); live
  `invoke()` check answers billed to Riwaq: `{kyc_verified: true, min_age: true}`.
- DoraHacks submission: https://dorahacks.io/build/55792
- Public world page: https://muse.ai/s/lm-riwq-xhe70xkqxqnxoxdv/sCAwkaiJkI8djVKb7iOmgGs3eLJ7M3GCvQuDX9fjPuc
- Demo video: https://raw.githubusercontent.com/Nabilkarem911/riwaq-agent/main/demo/riwaq-terminal3-demo.mp4

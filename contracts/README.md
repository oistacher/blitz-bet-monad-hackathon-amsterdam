# /contracts — Workstream 1 (Smart Contracts)

Foundry project. Full brief: [`../shared/briefs/agent1_contracts.md`](../shared/briefs/agent1_contracts.md)

```bash
curl -L https://foundry.paradigm.xyz | bash && foundryup
forge install foundry-rs/forge-std   # lib/ is gitignored
forge test
cp .env.example .env    # MONAD_RPC_URL + PRIVATE_KEY (per network!)
forge script script/Deploy.s.sol --rpc-url $MONAD_RPC_URL --broadcast
```

Owns `src/`, `test/`, `script/`. Must post-deploy: overwrite `../shared/deployment.json`.
Contract ABI is frozen in `../shared/abi.json` — never mutate those signatures.
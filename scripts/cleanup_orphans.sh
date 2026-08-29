#!/usr/bin/env bash
# One-off cleanup: oracle-cancels the two empty orphan markets left on the
# testnet vault by the pre-fix BettingStillOpen race. Pools are empty, so a
# cancel refunds nothing — it just tombstones the ids so they can't confuse
# anyone reading the explorer.
set -e
export PATH="$PATH:$HOME/.foundry/bin"
VAULT=0x143c51c6f1811183cf86b0a6f11106838071cc46
KEY=0xf1a7f856e771a6a7875dae69692e66d63615c089a73448c151b68038478d1593
RPC=https://testnet-rpc.monad.xyz
for MID in 6648067547539514856 16381347559206930052; do
  echo "cancelling market $MID"
  cast send "$VAULT" "cancelMarket(uint256)" "$MID" --private-key "$KEY" --rpc-url "$RPC" \
    | grep -E "^status|^transactionHash" || true
done
echo "done"
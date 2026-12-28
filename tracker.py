"""Prints the latest rewards of a Solana wallet in the terminal."""
from staking import calculations, solana

EPOCH_COUNT = 5


def main():
    address = input("Solana wallet address: ").strip()
    accounts = solana.stake_accounts(address)
    print(len(accounts), "delegated stake account(s)")
    if not accounts:
        return

    network = solana.network_state()
    print(f"About {network['epochs_per_year']:.0f} epochs per year")
    validators = {v["address"]: v for v in solana.validators()["list"]}

    addresses = [a["address"] for a in accounts]
    epochs = range(network["epoch"] - 1, network["epoch"] - 1 - EPOCH_COUNT, -1)
    rates = {address: [] for address in addresses}
    for epoch, by_account in solana.rewards({epoch: addresses for epoch in epochs}).items():
        print(f"\nEpoch {epoch}")
        if isinstance(by_account, Exception):
            print("  Could not be read:", by_account)
            continue
        for address, r in by_account.items():
            if r is None:
                print(f"  {address[:6]}...: no reward")
                continue
            gain = r["amount"] / calculations.LAMPORTS
            rates[address].append(r["amount"] / (r["postBalance"] - r["amount"]))
            print(f"  {address[:6]}...: +{gain:.6f} SOL ({rates[address][-1] * 100:.4f}%)")

    for a in accounts:
        v = validators.get(a["validator"])
        print(f"\nAccount {a['address'][:6]}...")
        print(f"  Validator: {(v and v['name']) or a['validator']}")
        if v:
            print(f"  Commission: {v['commission'] * 100:g}%")
        measured = rates[a["address"]]
        if measured:
            annual = calculations.compound_apy(sum(measured) / len(measured), network["epochs_per_year"])
            print(f"  Estimated annual yield: {annual * 100:.2f}%")


if __name__ == "__main__":
    main()

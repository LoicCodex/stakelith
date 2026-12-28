"""Prints the value and the gain of your tsTON (Tonstakers) in the terminal."""
import time

from staking import calculations, ton


def main():
    address = input("Tonkeeper address: ").strip()
    deposit = float(input("Total GRAM (formerly Toncoin) deposited (0 if you don't know): ").replace(",", ".") or 0)

    balance = ton.balances(address)["tsTON"]
    rate = ton.current_rate("tsTON")
    value = balance * rate
    thirty_days_ago = time.time() - 30 * ton.DAY
    measured = calculations.measured_apy([p for p in ton.rate_history("tsTON") if p[0] >= thirty_days_ago])

    print(f"\nBalance: {balance:.4f} tsTON")
    print(f"Rate:    1 tsTON = {rate:.4f} GRAM")
    print(f"Value:   {value:.4f} GRAM")
    if deposit:
        print(f"Gain:    {value - deposit:+.4f} GRAM")
    print(f"Yield advertised by the pool: {ton.pool_apy() * 100:.2f}%")
    if measured is not None:
        print(f"Yield measured over 30 days: {measured * 100:.2f}%")
        print(f"Estimated annual gain: {value * measured:.2f} GRAM")


if __name__ == "__main__":
    main()

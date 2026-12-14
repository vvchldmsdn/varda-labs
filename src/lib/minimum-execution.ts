export function minimumExecutionKrw(availableKrw: number, ratioPct: number) {
  // Compute decimal percentages exactly before rounding to an executable won.
  const [mantissa, exponent = "0"] = ratioPct.toString().split("e");
  const [whole, fractional = ""] = mantissa.split(".");
  const scale = Number(exponent) - fractional.length;
  const power = BigInt(`1${"0".repeat(Math.abs(scale))}`);
  const numerator = BigInt(`${whole}${fractional}`) * (scale > 0 ? power : BigInt(1));
  const denominator = BigInt(100) * (scale < 0 ? power : BigInt(1));
  const amount = BigInt(availableKrw) * numerator;
  return Number((amount + denominator - BigInt(1)) / denominator);
}

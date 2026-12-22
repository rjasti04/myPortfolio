/** Arithmetic by recursive descent, and nothing else: a name has no meaning here. NaN when it is not valid. */
export function calculate(expression: string): number {
  const tokens = expression.match(/[\d.]+|[-+*/()]/g) ?? [];
  const take = (...wanted: string[]) => (wanted.includes(tokens[0] ?? "") ? tokens.shift() : undefined);

  function factor(): number {
    const sign = take("+", "-");
    if (sign) return sign === "-" ? -factor() : factor();
    if (!take("(")) return Number(tokens.shift() ?? NaN);
    const value = sum();
    return take(")") ? value : NaN;
  }

  function product(): number {
    let value = factor();
    for (let sign = take("*", "/"); sign; sign = take("*", "/")) {
      value = sign === "*" ? value * factor() : value / factor();
    }
    return value;
  }

  function sum(): number {
    let value = product();
    for (let sign = take("+", "-"); sign; sign = take("+", "-")) {
      value = sign === "+" ? value + product() : value - product();
    }
    return value;
  }

  const result = sum();
  return tokens.length ? NaN : result;
}

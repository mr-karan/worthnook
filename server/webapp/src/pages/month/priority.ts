/** A card's synthesised payment category is the server's, not a user envelope,
 * so it does not count as a started plan. */
export function isPlanUnstarted(
  planCategories: readonly { isCreditCardPayment: boolean }[],
): boolean {
  return planCategories.filter((category) => category.isCreditCardPayment === false).length === 0;
}

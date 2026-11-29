/**
 * The chart of accounts. A crew's balance is the net of CREW_RECEIVABLE lines for that crew
 * (debits minus credits): positive means the crew owes, negative means the crew is in credit.
 */
export const ACCOUNT_NAME = {
  '1000': 'Remittances received',
  '1100': 'Owed by crews',
  '4000': 'Daily targets',
  '4100': 'Adjustments',
  '5100': 'Approved vehicle costs',
  '5900': 'Waived',
} as const;

export type AccountId = keyof typeof ACCOUNT_NAME;

export const A = {
  received: '1000',
  owed: '1100',
  target: '4000',
  adjust: '4100',
  costs: '5100',
  waived: '5900',
} as const satisfies Record<string, AccountId>;

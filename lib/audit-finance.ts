/**
 * Audit actions that concern money (2026-12-03): what the Accounts role sees as its audit trail.
 * Accounts staff only ever see these (enforced in GET /api/audit); others can ask for them with
 * scope=finance.
 */
export const FINANCE_AUDIT_ACTIONS: ReadonlyArray<readonly [string, string]> = [
  ["BILLING_PAYMENT_RECORDED", "Payment recorded"],
  ["BILLING_PAYMENT_ASSIGNED", "Paystack payment matched to a customer"],
  ["REFUND", "Refund"],
  ["BILLING_ADJUSTMENT", "Wallet adjustment"],
  ["BILLING_CHARGE_ADDED", "Charge added (installation, equipment)"],
  ["BILLING_DISCOUNT_SET", "Discount set"],
  ["BILLING_TERM_CHANGED", "Payment term changed"],
  ["BILLING_DAY_CLOSED", "Day closed"],
  ["BILLING_DOCUMENT_EMAILED", "Invoice or receipt e-mailed"],
  ["BILLING_PLAN_SAVED", "Plan or price changed"],
  ["BILLING_MODE_CHANGED", "Billing switched between dry run and live"],
  ["BILLING_SETTINGS_SAVED", "Billing cycle settings changed"],
  ["BILLING_BREAKER_TRIPPED", "Billing safety stop"],
  ["BILLING_PAYSTACK_SAVED", "Paystack settings changed"],
  ["BILLING_PAYSTACK_ACCOUNT", "Customer bank account (Paystack)"],
  ["BILLING_DOCUMENT_SETTINGS", "Invoice and receipt settings changed"],
  ["BILLING_IMPORT", "Customers imported into billing"],
  ["SUBSCRIPTION_CREATED", "Service created"],
  ["SUBSCRIPTION_CHANGED", "Service changed (plan, status)"],
  ["INVENTORY_RECEIPT", "Stock received (purchase)"],
];
export const FINANCE_ACTION_SET = new Set(FINANCE_AUDIT_ACTIONS.map(([a]) => a));

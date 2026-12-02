/**
 * Campaign Setup's one rule for "what is done and what is next": the step
 * rail and the release checklist both read it, so they cannot disagree.
 *
 * It only DESCRIBES state the database already holds. Nothing here gates a
 * write: every refusal still comes from the action or function behind the
 * step (set_campaign_visibility, the payment-option triggers, 1790101100).
 */

export type StepKey = 'campaign' | 'products' | 'details' | 'payment' | 'preview' | 'release';
export type Visibility = 'hidden' | 'testers' | 'members';

export const STEP_KEYS: StepKey[] = ['campaign', 'products', 'details', 'payment', 'preview', 'release'];
export const isStepKey = (v: string | null | undefined): v is StepKey => !!v && (STEP_KEYS as string[]).includes(v);

export interface ReadinessInput {
  hasCampaign: boolean;
  /** group_buys.status; only `open` takes orders */
  status: string | null;
  /** linked to the base44 ordering app and not set up for the storefront */
  base44Only: boolean;
  lineCount: number;
  /** storefront.campaign_settings row saved (the order-number code) */
  hasSettings: boolean;
  activeOptionCount: number;
  testerCount: number;
  visibility: Visibility;
}

export interface SetupStep {
  key: StepKey;
  label: string;
  done: boolean;
  /** the earlier step this one cannot be done without, in a sentence */
  needs?: { step: StepKey; text: string };
}

export function setupSteps(i: ReadinessInput): SetupStep[] {
  const campaign: SetupStep = { key: 'campaign', label: i.base44Only ? 'Campaign details' : 'Campaign', done: i.hasCampaign };
  // a campaign on the base44 ordering app has no storefront steps (one
  // platform per campaign, 1790101100): its lines, link and pull are on Products
  if (i.base44Only) return [campaign];
  const noCampaign = !i.hasCampaign ? { step: 'campaign' as StepKey, text: 'Create the campaign first.' } : undefined;
  return [
    campaign,
    { key: 'products', label: 'Products', done: i.lineCount > 0, needs: noCampaign },
    { key: 'details', label: 'Storefront details', done: i.hasSettings, needs: noCampaign },
    {
      key: 'payment', label: 'Payment options', done: i.activeOptionCount > 0,
      needs: noCampaign ?? (!i.hasSettings ? { step: 'details', text: 'Save the storefront details first: a payment option belongs to them.' } : undefined),
    },
    {
      key: 'preview', label: 'Tester preview', done: i.visibility !== 'hidden',
      needs: noCampaign ?? (!i.hasSettings
        ? { step: 'details', text: 'Save the storefront details first.' }
        : i.activeOptionCount === 0 && i.visibility === 'hidden'
          ? { step: 'payment', text: 'Add an active payment option first: a campaign cannot be shown without one.' }
          : undefined),
    },
    {
      key: 'release', label: 'Release to members', done: i.visibility === 'members' && i.status === 'open',
      needs: noCampaign ?? (i.visibility === 'hidden'
        ? { step: 'preview', text: 'Preview it with the testers first. A campaign is released from tester preview.' }
        : undefined),
    },
  ];
}

/** The step the page opens on when the URL names none: the first not done, else the last. */
export function firstOpenStep(steps: SetupStep[]): StepKey {
  return (steps.find(s => !s.done) ?? steps[steps.length - 1]).key;
}

export interface LaunchCheck {
  key: string;
  ok: boolean;
  /** required = set_campaign_visibility() refuses the release without it (or, for status, no order can be placed); advised = worth a look, never a gate */
  level: 'required' | 'advised';
  text: string;
  /** where it is fixed: a step of this page, or another page */
  step?: StepKey;
  href?: string;
  hrefLabel?: string;
}

export interface LaunchInput extends ReadinessInput {
  /** rails of the active payment options */
  activeRails: string[];
  hasMoralisKey: boolean;
  hasHeliusKey: boolean;
  hasShippoKey: boolean;
  /** null while not loaded: the check is left out rather than guessed */
  hasDefaultShipFrom: boolean | null;
  splitTotalPct: number | null;
  /** physical lines with no COA report on file */
  linesWithoutCoa: number | null;
}

export function launchChecks(i: LaunchInput): LaunchCheck[] {
  const evm = i.activeRails.some(r => r === 'eth' || r === 'base');
  const sol = i.activeRails.includes('sol');
  const out: LaunchCheck[] = [
    // advised, not required: set_campaign_visibility() does not ask for a line,
    // and this page adds no rule of its own
    { key: 'products', ok: i.lineCount > 0, level: 'advised', step: 'products',
      text: i.lineCount > 0 ? `${i.lineCount} product line${i.lineCount === 1 ? '' : 's'}` : 'No product lines: members would see an empty campaign' },
    { key: 'details', ok: i.hasSettings, level: 'required', step: 'details',
      text: i.hasSettings ? 'Storefront details saved' : 'Storefront details not saved' },
    { key: 'payment', ok: i.activeOptionCount > 0, level: 'required', step: 'payment',
      text: i.activeOptionCount > 0 ? `${i.activeOptionCount} active payment option${i.activeOptionCount === 1 ? '' : 's'}` : 'No active payment option' },
    { key: 'status', ok: i.status === 'open', level: 'required', step: 'preview',
      text: i.status === 'open' ? 'Open for orders' : `Status is ${i.status ?? 'unknown'}: members can see a published campaign, but only an open one takes orders` },
  ];
  if (evm) out.push({ key: 'moralis', ok: i.hasMoralisKey, level: 'advised', href: '/settings', hrefLabel: 'Settings',
    text: i.hasMoralisKey ? 'Ethereum / Base payments can be verified' : 'No Moralis key: Ethereum and Base payments will not verify on their own' });
  if (sol) out.push({ key: 'helius', ok: i.hasHeliusKey, level: 'advised', href: '/settings', hrefLabel: 'Settings',
    text: i.hasHeliusKey ? 'Solana payments can be verified' : 'No Helius key: Solana payments will not verify on their own' });
  if (i.splitTotalPct != null) out.push({ key: 'split', ok: Math.abs(i.splitTotalPct - 100) <= 0.01, level: 'advised', href: '/settings', hrefLabel: 'Settings',
    text: Math.abs(i.splitTotalPct - 100) <= 0.01 ? 'Profit split totals 100%' : `Profit split totals ${+i.splitTotalPct.toFixed(2)}%, not 100%` });
  out.push({ key: 'shippo', ok: i.hasShippoKey, level: 'advised', href: '/settings', hrefLabel: 'Settings',
    text: i.hasShippoKey ? 'Shippo token saved (labels and tracking)' : 'No Shippo token: labels cannot be bought when it is time to ship' });
  if (i.hasDefaultShipFrom != null) out.push({ key: 'shipfrom', ok: i.hasDefaultShipFrom, level: 'advised', href: '/receiving', hrefLabel: 'Receiving',
    text: i.hasDefaultShipFrom ? 'Default ship-from address set' : 'No default ship-from address (Receiving → Addresses)' });
  if (i.linesWithoutCoa != null && i.lineCount > 0) out.push({ key: 'coa', ok: i.linesWithoutCoa === 0, level: 'advised', href: '/coa-reports', hrefLabel: 'COA Reports',
    text: i.linesWithoutCoa === 0 ? 'Every product has a COA report' : `${i.linesWithoutCoa} product${i.linesWithoutCoa === 1 ? ' has' : 's have'} no COA report yet (fine if the reports come later)` });
  return out;
}

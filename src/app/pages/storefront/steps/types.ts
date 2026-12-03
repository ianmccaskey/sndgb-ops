import type { StepKey, Visibility } from '@/lib/campaignReadiness';

export type CampaignSettingsRow = {
  group_buy_id: number;
  code: string;
  published: boolean;
  /** shown to the tester list only; never true together with published (1790106300) */
  tester_preview: boolean;
  description_md: string | null;
  payment_instructions_md: string | null;
  near_default_rail: string | null;
  insurance_rate_pct: string;
  next_order_seq: number;
  /** opaque version token (updated_at) handed back on save — a stale page refuses instead of overwriting */
  version: string;
};
export type OptionRow = { id: number; group_buy_id?: number | null; rail: string; token: string; address: string; label: string | null; active: boolean; sort: number; orders_using: string; wallet_name: string | null };
export type WalletRow = { id: number; name: string; chain: string; address: string | null; active: boolean; is_default: boolean | null };
export type TesterRow = { auth_user_id: string; email: string; name: string | null; added_at: string; added_by: string };
export type StatsRow = { unpaid: string; payment_submitted: string; paid: string; cancelled: string; not_imported: string; number_collisions: string; last_placed_at: string | null };

export const STOREFRONT_ORIGIN = 'https://p2collective.app';
/** The p2collective-media bucket's CDN, where campaign images are served (p2collective-app SPACES_CDN_HOST). */
export const STOREFRONT_MEDIA_ORIGIN = 'https://p2collective-media.nyc3.cdn.digitaloceanspaces.com';
export const campaignMediaUrl = (spacesKey: string) => `${STOREFRONT_MEDIA_ORIGIN}/${spacesKey.split('/').map(encodeURIComponent).join('/')}`;
export const RAIL_LABEL: Record<string, string> = { eth: 'Ethereum', sol: 'Solana', base: 'Base', cash: 'Cash' };
export const storefrontUrlOf = (groupBuyId: number) => `${STOREFRONT_ORIGIN}/group-buys/${groupBuyId}`;

/**
 * Who sees the campaign, shared by the Tester preview and Release steps.
 * The page owns it; `apply` is the one call of setStorefrontCampaignVisibility.
 */
export interface VisibilityControl {
  visibility: Visibility;
  /** the change being confirmed, if any */
  confirm: Visibility | null;
  setConfirm: (v: Visibility | null) => void;
  busy: boolean;
  apply: (next: Visibility) => void;
  message: { ok: boolean; text: string } | null;
}

export type GoToStep = (step: StepKey) => void;

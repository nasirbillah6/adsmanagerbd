import "dotenv/config";
import crypto from "crypto";
import dns from "dns";
import express from "express";
import fs from "fs";
import http from "http";
import net from "net";
import path from "path";
import zlib from "zlib";
import { fileURLToPath } from "url";
import nodemailer from "nodemailer";
import { GoogleGenAI, Modality, ThinkingLevel, Type } from "@google/genai";
import type { LiveServerMessage } from "@google/genai";
import { WebSocket, WebSocketServer } from "ws";
import { createRequire } from "module";
import type webPushTypes from "web-push";
const require = createRequire(import.meta.url);
const webPush = require("web-push") as typeof webPushTypes;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : __dirname;
try {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
} catch {
  // ignore directory creation error
}
const COMMUNITY_FILE = path.join(DATA_DIR, ".community-store.json");

const ALLOWED_VOICES = new Set(["Kore", "Puck", "Charon", "Fenrir", "Zephyr"]);

const DEFAULT_BAD_WORDS = [
  "madarchod", "banchod", "khanki", "magi", "chuda", "harami", "sala", "kuttar",
  "fuck", "fucking", "bitch", "bastard", "asshole", "dick", "motherfucker", "slut", "whore"
];

interface CommunityReply {
  id: string;
  authorId: string;
  authorName: string;
  authorUsername: string;
  authorRole: string;
  text: string;
  createdAt: number;
  time: string;
}

interface CommunityComment {
  id: string;
  authorId: string;
  authorName: string;
  authorUsername: string;
  authorRole: string;
  text: string;
  likes: string[];
  replies: CommunityReply[];
  createdAt: number;
  time: string;
}

interface CommunityPollOption {
  id: string;
  label: string;
  votes: string[];
}

interface CommunityPost {
  id: string;
  authorId: string;
  authorName: string;
  authorUsername: string;
  authorRole: string;
  authorPic: string;
  tag: string;
  platform: string;
  workTitle: string;
  feeling?: string;
  bgStyle?: string;
  content: string;
  imageData: string;
  poll: { question: string; options: CommunityPollOption[] } | null;
  reactions: Record<string, string[]>;
  comments: CommunityComment[];
  shares?: number;
  sharedFrom?: { id: string; authorName: string; authorUsername: string; content: string; imageData?: string; time?: string } | null;
  pinned: boolean;
  commentsLocked?: boolean;
  official?: boolean;
  editedAt?: number;
  createdAt: number;
  updatedAt: number;
  time: string;
}

interface TeamChatMessage {
  id: string;
  sender: string;
  role: string;
  username: string;
  authorId: string;
  text: string;
  tag: string;
  replyTo: { id: string; sender: string; text: string } | null;
  pinned: boolean;
  reactions: Record<string, string[]>;
  fileData?: string;
  fileName?: string;
  fileType?: string;
  audioData?: string;
  audioMime?: string;
  audioDuration?: number;
  time: string;
  ts: number;
}

interface UserWarning {
  id: string;
  targetUsername: string;
  targetName: string;
  reason: string;
  issuedBy: string;
  ts: number;
  time: string;
  ack: boolean;
}

interface ModerationReport {
  id: string;
  itemType: string;
  postId: string;
  commentId: string;
  msgId: string;
  targetUsername: string;
  targetName: string;
  reason: string;
  reportedBy: string;
  snippet: string;
  ts: number;
  time: string;
  status: string;
}

interface DirectMessage {
  id: string;
  fromUsername: string;
  fromName: string;
  fromRole: string;
  toUsername: string;
  toName: string;
  text: string;
  fileData?: string;
  fileName?: string;
  fileType?: string;
  audioData?: string;
  audioDuration?: number;
  read: boolean;
  ts: number;
  time: string;
}

interface CommunityNotification {
  id: string;
  toUsername: string;
  kind: string;
  text: string;
  fromName: string;
  fromUsername: string;
  postId?: string;
  meta?: Record<string, unknown>;
  read: boolean;
  ts: number;
  time: string;
}

interface GeoLocationInfo {
  lat: number;
  lng: number;
  city?: string;
  region?: string;
  country?: string;
  countryCode?: string;
  isp?: string;
  accuracy?: number;
  source: "ip" | "gps";
  updatedAt: number;
}

interface LoginAuditEntry {
  id: string;
  username: string;
  name: string;
  role: string;
  ip: string;
  device: string;
  ts: number;
  time: string;
  location?: GeoLocationInfo;
}

interface FailedLoginAttempt {
  id: string;
  identity: string;
  ip: string;
  device: string;
  reason: string;
  ts: number;
  time: string;
}

interface CommunityStore {
  posts: CommunityPost[];
  chat: TeamChatMessage[];
  dms: DirectMessage[];
  notifications: CommunityNotification[];
  moderation: {
    badWords: string[];
    warnings: UserWarning[];
    mutedUsers: Record<string, { until: number; reason: string; by: string }>;
    reports: ModerationReport[];
    verifiedUsers: string[];
    feedFrozen: boolean;
    broadcasts: { id: string; text: string; by: string; ts: number; time: string }[];
    revokedUsers: Record<string, number>;
    loginAudit: LoginAuditEntry[];
    failedLogins: FailedLoginAttempt[];
    blockedIps: Record<string, { until: number; reason: string; by: string; ts: number }>;
  };
}

function createEmptyCommunity(): CommunityStore {
  return {
    posts: [],
    chat: [],
    dms: [],
    notifications: [],
    moderation: {
      badWords: [...DEFAULT_BAD_WORDS],
      warnings: [],
      mutedUsers: {},
      reports: [],
      verifiedUsers: ["admin"],
      feedFrozen: false,
      broadcasts: [],
      revokedUsers: {},
      loginAudit: [],
      failedLogins: [],
      blockedIps: {},
    },
  };
}

function normalizeCommunityStore(raw?: Partial<CommunityStore> | null): CommunityStore {
  const base = createEmptyCommunity();
  if (!raw || typeof raw !== "object") return base;
  return {
    posts: Array.isArray(raw.posts) ? raw.posts : [],
    chat: Array.isArray(raw.chat) ? raw.chat : [],
    dms: Array.isArray(raw.dms) ? raw.dms : [],
    notifications: Array.isArray(raw.notifications) ? raw.notifications : [],
    moderation: {
      badWords: Array.isArray(raw.moderation?.badWords) && raw.moderation.badWords.length
        ? raw.moderation.badWords
        : base.moderation.badWords,
      warnings: Array.isArray(raw.moderation?.warnings) ? raw.moderation.warnings : [],
      mutedUsers: raw.moderation?.mutedUsers && typeof raw.moderation.mutedUsers === "object" ? raw.moderation.mutedUsers : {},
      reports: Array.isArray(raw.moderation?.reports) ? raw.moderation.reports : [],
      verifiedUsers: Array.isArray(raw.moderation?.verifiedUsers) && raw.moderation.verifiedUsers.length
        ? Array.from(new Set(["admin", ...raw.moderation.verifiedUsers.map((u) => String(u || "").trim().toLowerCase()).filter(Boolean)]))
        : ["admin"],
      feedFrozen: Boolean(raw.moderation?.feedFrozen),
      broadcasts: Array.isArray(raw.moderation?.broadcasts) ? raw.moderation.broadcasts : [],
      revokedUsers: raw.moderation?.revokedUsers && typeof raw.moderation.revokedUsers === "object" ? raw.moderation.revokedUsers : {},
      loginAudit: Array.isArray(raw.moderation?.loginAudit) ? raw.moderation.loginAudit : [],
      failedLogins: Array.isArray(raw.moderation?.failedLogins) ? raw.moderation.failedLogins : [],
      blockedIps: raw.moderation?.blockedIps && typeof raw.moderation.blockedIps === "object" ? raw.moderation.blockedIps : {},
    },
  };
}

function loadCommunityStore(): CommunityStore {
  try {
    if (fs.existsSync(COMMUNITY_FILE)) {
      const raw = JSON.parse(fs.readFileSync(COMMUNITY_FILE, "utf8")) as Partial<CommunityStore>;
      return normalizeCommunityStore(raw);
    }
  } catch {
    // ignore corrupt file and start fresh
  }
  return createEmptyCommunity();
}

const communityStore: CommunityStore = loadCommunityStore();
let localStoreUpdatedAt = 0;
try {
  if (fs.existsSync(COMMUNITY_FILE)) {
    localStoreUpdatedAt = Math.max(localStoreUpdatedAt, Math.trunc(fs.statSync(COMMUNITY_FILE).mtimeMs));
  }
} catch {
  // ignore stat error
}
let saveCommunityTimer: ReturnType<typeof setTimeout> | null = null;
function persistCommunityStore() {
  localStoreUpdatedAt = Date.now();
  if (saveCommunityTimer) clearTimeout(saveCommunityTimer);
  saveCommunityTimer = setTimeout(() => {
    try {
      fs.writeFileSync(COMMUNITY_FILE, JSON.stringify(communityStore), "utf8");
    } catch {
      // ignore write errors
    }
  }, 250);
  if (typeof scheduleCloudStoreBackup === "function") {
    scheduleCloudStoreBackup();
  }
}

function findBadWord(text: string, words: string[]): string | null {
  const normalized = String(text || "").toLowerCase();
  if (!normalized) return null;
  for (const w of words) {
    const clean = String(w || "").trim().toLowerCase();
    if (!clean || clean.length < 2) continue;
    const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(^|[^a-z0-9\u0980-\u09ff])${escaped}($|[^a-z0-9\u0980-\u09ff])`, "i");
    if (re.test(normalized) || (clean.length >= 4 && normalized.includes(clean))) {
      return clean;
    }
  }
  return null;
}

// =========================================================================
// CENTRAL SERVER WORKSPACE, AUTH (scrypt + HMAC Bearer) & ENTERPRISE APIs
// =========================================================================
const WORKSPACE_FILE = path.join(DATA_DIR, ".workspace-store.json");

type SubscriptionPlanKey = "daily" | "weekly" | "monthly" | "yearly" | "lifetime";

interface SubscriptionPlanConfig {
  key: SubscriptionPlanKey;
  label: string;
  days: number;
  price: number;
  enabled: boolean;
}

interface SubPayBankAccount {
  id: string;
  bankName: string;
  holder: string;
  accountNumber: string;
  branch: string;
}

const SNAPSHOTS_DIR = path.join(DATA_DIR, ".snapshots");

interface SubscriptionConfig {
  trialDays: number;
  graceDays?: number;
  referralBonusDays?: number;
  payInfo: string;
  bkash?: string;
  nagad?: string;
  rocket?: string;
  bankInfo?: string;
  bankAccounts?: SubPayBankAccount[];
  autoActivateOnPaid?: boolean;
  plans: Record<SubscriptionPlanKey, SubscriptionPlanConfig>;
}

interface TwoFactorConfig {
  enabled: boolean;
  secretEnc: string;
  pendingSecretEnc?: string;
  recoveryHashes: string[];
  enabledAt?: number;
}

interface SaasReferralLog {
  id: string;
  referrerId: string;
  referrerUsername: string;
  referrerName: string;
  referredId: string;
  referredUsername: string;
  referredName: string;
  code: string;
  bonusDays: number;
  status: "pending" | "rewarded";
  triggerPlan?: string;
  createdAt: number;
  rewardedAt?: number;
  time: string;
}

interface SubscriptionRequest {
  id: string;
  userId: string;
  userNumber: number;
  name: string;
  username: string;
  phone: string;
  email: string;
  planKey: SubscriptionPlanKey;
  planLabel: string;
  days: number;
  price: number;
  originalPrice?: number;
  discount?: number;
  couponCode?: string;
  grantBypass?: boolean;
  method: string;
  trxId: string;
  senderPhone: string;
  note: string;
  status: "pending" | "approved" | "rejected";
  adminNote?: string;
  decidedBy?: string;
  decidedAt?: number;
  createdAt: number;
  time: string;
}

interface CouponItem {
  id: string;
  code: string;
  type: "pct" | "flat";
  value: number;
  maxUses: number;
  usedCount: number;
  minPrice: number;
  expiryDate: string;
  active: boolean;
  note: string;
  createdAt: number;
}

interface ServerAccount {
  id: string;
  userNumber: number;
  name: string;
  username: string;
  email: string;
  phone: string;
  passwordHash: string;
  legacyPassHash?: string;
  role: string;
  explicitAdminRole?: boolean;
  ownerAccountId?: string;
  createdByAccountId?: string;
  plan?: string;
  expiryDate?: string;
  subscriptionBypass?: boolean;
  status: string;
  statusReason?: string;
  statusUpdatedAt?: number;
  statusUpdatedBy?: string;
  lastLogin?: string;
  loginCount?: number;
  updatedAt: number;
  permissions?: Record<string, unknown>;
  referralCode?: string;
  referredByAccountId?: string;
  referredByCode?: string;
  referralRewarded?: boolean;
  emailVerified?: boolean;
  emailVerifiedAt?: number;
  isNewAccount?: boolean;
  phoneVerified?: boolean;
  phoneVerifiedAt?: number;
  phoneVerifyRequestedAt?: number;
  pic?: string;
  coverPic?: string;
  bio?: string;
  website?: string;
  agencyName?: string;
  agencyTagline?: string;
  agencyWebsite?: string;
  agencyLogoUrl?: string;
  agencyCoverUrl?: string;
  twoFactor?: TwoFactorConfig;
  deleteSecretPin?: string;
  requireDeletePin?: boolean;
}

interface WebhookPaymentItem {
  id: string;
  trxId: string;
  amount: number;
  method: string;
  senderPhone: string;
  customerName: string;
  customerId?: string;
  note: string;
  source: string;
  status: "verified" | "claimed";
  claimedAt?: number;
  claimedBy?: string;
  ts: number;
  time: string;
}

interface RememberSessionRecord {
  tokenHash: string;
  userId: string;
  username: string;
  role: string;
  rememberMe: boolean;
  createdAt: number;
  exp: number;
}

interface LiveUpdateStatus {
  stage: "idle" | "updating" | "ready";
  message: string;
  versionLabel: string;
  reloadEpoch: number;
  screenLock?: boolean;
  updateMode?: "optional" | "force";
  changelog?: string;
  targetBuildHash?: string;
  updatedAt: number;
  updatedBy?: string;
}

interface TargetedAnnouncement {
  id: string;
  title: string;
  message: string;
  target: "all" | "trial" | "expiring" | "paid" | "staff" | "user";
  level: "info" | "warn" | "urgent";
  ctaLabel?: string;
  ctaUrl?: string;
  active: boolean;
  createdBy: string;
  createdAt: number;
  time: string;
  readBy: string[];
}

interface WebhookEventLog {
  id: string;
  ts: number;
  time: string;
  sourceIp: string;
  status: "ok" | "duplicate" | "rejected" | "error";
  httpStatus: number;
  method: string;
  trxId: string;
  amount: number;
  summary: string;
}

interface ContactVerificationChallenge {
  userId: string;
  channel: "email" | "phone";
  target: string;
  codeHash: string;
  exp: number;
  attempts: number;
  lastSentAt: number;
}

interface WorkspaceStore {
  adminUsername?: string;
  adminPassHash: string;
  adminPassEnvDigest?: string;
  adminTwoFactor?: TwoFactorConfig;
  adminProfile: Record<string, unknown>;
  adminEmailVerified?: boolean;
  adminEmailVerifiedAt?: number;
  adminPhoneVerified?: boolean;
  adminPhoneVerifiedAt?: number;
  verificationChallenges?: Record<string, ContactVerificationChallenge>;
  nextUserId: number;
  accounts: ServerAccount[];
  workspaces: Record<string, Record<string, unknown>>;
  superAdminMeta: Record<string, unknown>;
  globalRules: Record<string, unknown>;
  webhookPayments: WebhookPaymentItem[];
  webhookLogs: WebhookEventLog[];
  subscriptionConfig: SubscriptionConfig;
  subscriptionRequests: SubscriptionRequest[];
  coupons: CouponItem[];
  saasReferrals: SaasReferralLog[];
  announcements: TargetedAnnouncement[];
  trustedAdminIps: string[];
  rememberSessions: RememberSessionRecord[];
  liveUpdateStatus: LiveUpdateStatus;
  lastDeployedBuildHash: string;
  webhookSecret: string;
  sessionSigningSecret: string;
  platformTrash?: PlatformTrashItem[];
  portals?: Record<string, PortalRecord>;
  portalOrders?: PortalOrderItem[];
  portalPayments?: PortalPaymentItem[];
  portalMessages?: PortalMessageItem[];
  portalApprovals?: PortalApprovalItem[];
  vapidKeys?: { publicKey: string; privateKey: string; subject: string };
  pushSubscriptions?: PushSubscriptionRecord[];
  nativePushDevices?: NativePushDeviceRecord[];
  nativePushAlerts?: NativePushAlertItem[];
  serverMetaMonitorState?: Record<string, { rejectedIds?: string[]; completedIds?: string[]; checkedAt?: number }>;
  clientIntakeLinks?: Record<string, { token: string; workspaceKey: string; agencyName?: string; agencyLogo?: string; createdAt: number; updatedAt: number }>;
  clientIntakes?: ClientIntakeItem[];
}

interface ClientIntakeItem {
  id: string;
  workspaceKey: string;
  token: string;
  name: string;
  phone: string;
  pageName?: string;
  pageLink?: string;
  metaPageId?: string;
  email?: string;
  budget?: string;
  note?: string;
  status: "pending" | "approved" | "cancelled";
  ts: number;
  time: string;
  resolvedAt?: number;
}

interface PushSubscriptionRecord {
  id: string;
  endpoint: string;
  keys: { p256dh: string; auth: string };
  userId: string;
  username: string;
  role: string;
  workspaceKey: string;
  prefs?: { payment?: boolean; lowCard?: boolean; login?: boolean };
  userAgent?: string;
  createdAt: number;
  updatedAt: number;
}

interface NativePushDeviceRecord {
  userId: string;
  username: string;
  role: string;
  workspaceKey: string;
  prefs?: { payment?: boolean; lowCard?: boolean; login?: boolean };
  updatedAt: number;
}

interface NativePushAlertItem {
  id: string;
  ts: number;
  title: string;
  body: string;
  url?: string;
  tag?: string;
  superAdmins?: boolean;
  usernames?: string[];
  userIds?: string[];
  workspaceKeys?: string[];
  excludeUsernames?: string[];
  excludeUserIds?: string[];
  prefKey?: "payment" | "lowCard" | "login";
  allUsers?: boolean;
}

interface PortalRecord {
  workspaceKey: string;
  ownerAccountId: string;
  payload: Record<string, unknown>;
  updatedAt: number;
}

interface PortalOrderItem {
  id: string;
  portalKey: string;
  workspaceKey: string;
  customerId: string;
  customerName: string;
  phone: string;
  platform: string;
  campName: string;
  budget: number;
  days: number;
  note: string;
  status?: "pending" | "running" | "completed" | "cancelled";
  adminReply?: string;
  statusUpdatedAt?: number;
  ts: number;
  time: string;
}

interface PortalMessageItem {
  id: string;
  portalKey: string;
  workspaceKey: string;
  customerId: string;
  customerName: string;
  sender: "client" | "admin";
  senderName: string;
  text: string;
  ts: number;
  time: string;
}

interface PortalApprovalItem {
  id: string;
  portalKey: string;
  workspaceKey: string;
  customerId: string;
  customerName: string;
  workKey: string;
  campName: string;
  decision: "approved" | "changes_requested";
  feedback: string;
  resolved?: boolean;
  ts: number;
  time: string;
}

interface PortalPaymentItem {
  id: string;
  portalKey: string;
  workspaceKey: string;
  customerId: string;
  customerName: string;
  phone: string;
  amount: number;
  method: string;
  trxId: string;
  note: string;
  screenshotData?: string;
  ts: number;
  time: string;
}

interface PlatformTrashItem {
  id: string;
  type: "full_software" | "full_workspace" | "single_agency";
  label: string;
  deletedAt: string;
  deletedBy: string;
  ts: number;
  targetWorkspaceKey?: string;
  targetAccountId?: string;
  targetAgencyName?: string;
  summary: {
    accountsCount: number;
    workspacesCount: number;
    postsCount: number;
    customersCount: number;
    worksCount: number;
  };
  snapshot: {
    accounts?: ServerAccount[];
    workspaces?: Record<string, Record<string, unknown>>;
    superAdminMeta?: Record<string, unknown>;
    globalRules?: Record<string, unknown>;
    subscriptionConfig?: SubscriptionConfig;
    subscriptionRequests?: SubscriptionRequest[];
    coupons?: CouponItem[];
    saasReferrals?: SaasReferralLog[];
    announcements?: TargetedAnnouncement[];
    webhookPayments?: WebhookPaymentItem[];
    webhookLogs?: WebhookEventLog[];
    nextUserId?: number;
    community?: CommunityStore;
    clientMasterSnapshot?: Record<string, unknown> | null;
    singleWorkspaceKey?: string;
    singleWorkspaceDb?: Record<string, unknown> | null;
    singleAccountBranding?: {
      accountId?: string;
      isMaster?: boolean;
      agencyName?: string;
      agencyTagline?: string;
      agencyLogoUrl?: string;
      agencyCoverUrl?: string;
    } | null;
  };
}

const SUB_PLAN_KEYS: SubscriptionPlanKey[] = ["daily", "weekly", "monthly", "yearly", "lifetime"];

function createDefaultSubscriptionConfig(): SubscriptionConfig {
  return {
    trialDays: 7,
    graceDays: 0,
    referralBonusDays: 7,
    payInfo: "",
    bkash: "",
    nagad: "",
    rocket: "",
    bankInfo: "",
    bankAccounts: [],
    autoActivateOnPaid: true,
    plans: {
      daily: { key: "daily", label: "Daily (1 Day)", days: 1, price: 20, enabled: true },
      weekly: { key: "weekly", label: "Weekly (7 Days)", days: 7, price: 100, enabled: true },
      monthly: { key: "monthly", label: "Monthly (30 Days)", days: 30, price: 350, enabled: true },
      yearly: { key: "yearly", label: "Yearly (365 Days)", days: 365, price: 3000, enabled: true },
      lifetime: { key: "lifetime", label: "Lifetime", days: 0, price: 8000, enabled: true },
    },
  };
}

function normalizeSubscriptionConfig(raw?: Partial<SubscriptionConfig> | null): SubscriptionConfig {
  const def = createDefaultSubscriptionConfig();
  const rawPlans = (raw?.plans && typeof raw.plans === "object" ? raw.plans : {}) as Record<string, Partial<SubscriptionPlanConfig>>;
  const plans = { ...def.plans };
  for (const key of SUB_PLAN_KEYS) {
    const src = rawPlans[key];
    if (src && typeof src === "object") {
      const priceNum = Number(src.price);
      const daysNum = Number(src.days);
      plans[key] = {
        key,
        label: String(src.label || def.plans[key].label).trim().slice(0, 60) || def.plans[key].label,
        days: key === "lifetime" ? 0 : (Number.isFinite(daysNum) && daysNum > 0 ? Math.min(3650, Math.round(daysNum)) : def.plans[key].days),
        price: Number.isFinite(priceNum) && priceNum >= 0 ? Math.round(priceNum * 100) / 100 : def.plans[key].price,
        enabled: src.enabled !== false,
      };
    }
  }
  const tDays = Number(raw?.trialDays);
  const gDays = Number(raw?.graceDays);
  const refDays = Number(raw?.referralBonusDays);
  const rawBanks: unknown[] = Array.isArray(raw?.bankAccounts) ? raw.bankAccounts : [];
  const bankAccounts: SubPayBankAccount[] = rawBanks
    .filter((b): b is Record<string, unknown> => Boolean(b && typeof b === "object"))
    .slice(0, 12)
    .map((b, idx) => ({
      id: String(b.id || `sb_${idx + 1}`).slice(0, 40),
      bankName: String(b.bankName || "").trim().slice(0, 80),
      holder: String(b.holder || "").trim().slice(0, 80),
      accountNumber: String(b.accountNumber || "").trim().slice(0, 60),
      branch: String(b.branch || "").trim().slice(0, 80),
    }))
    .filter(b => Boolean(b.bankName || b.accountNumber));
  return {
    trialDays: Number.isFinite(tDays) && tDays >= 1 ? Math.min(90, Math.round(tDays)) : 7,
    graceDays: Number.isFinite(gDays) && gDays >= 0 ? Math.min(15, Math.round(gDays)) : 0,
    referralBonusDays: Number.isFinite(refDays) && refDays >= 0 ? Math.min(90, Math.round(refDays)) : 7,
    payInfo: typeof raw?.payInfo === "string" ? raw.payInfo.trim().slice(0, 300) : def.payInfo,
    bkash: typeof raw?.bkash === "string" ? raw.bkash.trim().slice(0, 60) : "",
    nagad: typeof raw?.nagad === "string" ? raw.nagad.trim().slice(0, 60) : "",
    rocket: typeof raw?.rocket === "string" ? raw.rocket.trim().slice(0, 60) : "",
    bankInfo: typeof raw?.bankInfo === "string" ? raw.bankInfo.trim().slice(0, 350) : "",
    bankAccounts,
    autoActivateOnPaid: raw?.autoActivateOnPaid !== false,
    plans,
  };
}

function todayUtcStr(): string {
  return new Date().toISOString().slice(0, 10);
}

function addDaysUtc(baseDateStr: string, days: number): string {
  const clean = /^\d{4}-\d{2}-\d{2}$/.test(baseDateStr) ? baseDateStr : todayUtcStr();
  const d = new Date(`${clean}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + Math.max(0, Math.round(days)));
  return d.toISOString().slice(0, 10);
}

function getEffectiveBillingAccount(acc?: ServerAccount | null): ServerAccount | null | undefined {
  if (!acc) return acc;
  if (acc.ownerAccountId && typeof workspaceStore !== "undefined") {
    return workspaceStore.accounts.find((a) => a.id === acc.ownerAccountId) || acc;
  }
  return acc;
}

function getAccountGraceState(acc?: ServerAccount | null): { expired: boolean; inGrace: boolean; graceEndsOn: string } {
  const eff = getEffectiveBillingAccount(acc);
  if (!eff || eff.role === "super_admin" || eff.id === "legacy-super-admin" || eff.subscriptionBypass) {
    return { expired: false, inGrace: false, graceEndsOn: "" };
  }
  const planLower = String(eff.plan || "").trim().toLowerCase();
  if (planLower === "lifetime" && !eff.expiryDate) {
    return { expired: false, inGrace: false, graceEndsOn: "" };
  }
  if (!eff.expiryDate) return { expired: false, inGrace: false, graceEndsOn: "" };
  const todayStr = todayUtcStr();
  if (eff.expiryDate >= todayStr) return { expired: false, inGrace: false, graceEndsOn: "" };
  const gDays = Math.max(0, Math.min(15, Number(workspaceStore?.subscriptionConfig?.graceDays) || 0));
  const graceEndsOn = gDays > 0 ? addDaysUtc(eff.expiryDate, gDays) : eff.expiryDate;
  if (gDays > 0 && todayStr <= graceEndsOn) {
    return { expired: false, inGrace: true, graceEndsOn };
  }
  return { expired: true, inGrace: false, graceEndsOn };
}

function isServerAccountExpired(acc?: ServerAccount | null): boolean {
  return getAccountGraceState(acc).expired;
}

const SERVER_BOOT_ID = crypto.randomBytes(6).toString("hex");
let cachedPkgVersion = "82.17.0";
try {
  const pkgRaw = JSON.parse(fs.readFileSync(path.resolve(__dirname, "package.json"), "utf8")) as { version?: string };
  if (pkgRaw?.version) cachedPkgVersion = String(pkgRaw.version);
} catch {
  // ignore
}

let cachedBuildHashVal = "";
let cachedBuildHashTs = 0;
function getAppBuildHash(force = false): string {
  const now = Date.now();
  if (!force && cachedBuildHashVal && now - cachedBuildHashTs < 4000) {
    return cachedBuildHashVal;
  }
  const h = crypto.createHash("sha256");
  h.update(cachedPkgVersion);
  const trackedFiles = [
    "package.json",
    "index.html",
    "server.ts",
    "public/app.js",
    "public/style.css",
    "public/sw.js",
    "public/ads-park-video.html",
    "dist/index.html",
    "dist/app.js",
    "dist/style.css",
    "dist/sw.js",
  ];
  for (const rel of trackedFiles) {
    const abs = path.resolve(__dirname, rel);
    try {
      const st = fs.statSync(abs);
      if (st.isFile()) {
        h.update(`${rel}:${st.size}:${Math.trunc(st.mtimeMs)};`);
      }
    } catch {
      // file optional (e.g. dist in dev mode)
    }
  }
  cachedBuildHashVal = h.digest("hex").slice(0, 16);
  cachedBuildHashTs = now;
  return cachedBuildHashVal;
}

function createDefaultLiveUpdateStatus(): LiveUpdateStatus {
  return {
    stage: "idle",
    message: "",
    versionLabel: cachedPkgVersion,
    reloadEpoch: 1,
    screenLock: false,
    updateMode: "optional",
    changelog: "",
    targetBuildHash: "",
    updatedAt: Date.now(),
  };
}

function normalizeLiveUpdateStatus(raw?: Partial<LiveUpdateStatus> | null): LiveUpdateStatus {
  const def = createDefaultLiveUpdateStatus();
  const stage = raw?.stage === "updating" || raw?.stage === "ready" ? raw.stage : "idle";
  const updateMode = raw?.updateMode === "force" ? "force" : "optional";
  return {
    stage,
    message: typeof raw?.message === "string" ? raw.message.trim().slice(0, 240) : "",
    versionLabel: typeof raw?.versionLabel === "string" && raw.versionLabel.trim() ? raw.versionLabel.trim().slice(0, 40) : def.versionLabel,
    reloadEpoch: Math.max(1, Number(raw?.reloadEpoch) || 1),
    screenLock: stage === "updating" && Boolean(raw?.screenLock),
    updateMode,
    changelog: typeof raw?.changelog === "string" ? raw.changelog.trim().slice(0, 600) : "",
    targetBuildHash: typeof raw?.targetBuildHash === "string" ? raw.targetBuildHash.trim().slice(0, 80) : "",
    updatedAt: Number(raw?.updatedAt) || def.updatedAt,
    updatedBy: typeof raw?.updatedBy === "string" ? raw.updatedBy.slice(0, 40) : undefined,
  };
}

function generateReferralCode(seedNum: number, username = ""): string {
  const numPart = String(Math.max(1, seedNum)).padStart(3, "0");
  const cleanUser = username.replace(/[^a-zA-Z0-9]/g, "").toUpperCase().slice(0, 3) || "USR";
  const rand = crypto.randomBytes(2).toString("hex").toUpperCase();
  return `ADS${numPart}${cleanUser}${rand}`.slice(0, 14);
}

function getEnvAdminProfileDefaults(): { username: string; name: string; email: string; phone: string } {
  const envUname = String(process.env.ADMIN_USERNAME || "").trim().toLowerCase();
  const envName = String(process.env.ADMIN_NAME || "").trim().slice(0, 80);
  const envEmail = String(process.env.ADMIN_EMAIL || "").trim().toLowerCase();
  const envPhone = String(process.env.ADMIN_PHONE || "").trim();
  return {
    username: /^[a-z0-9._-]{3,40}$/.test(envUname) ? envUname : "admin",
    name: envName || "Super Admin",
    email: envEmail && envEmail !== "admin@example.com" && envEmail.includes("@") ? envEmail : "admin@example.com",
    phone: envPhone && envPhone !== "01700000000" ? envPhone : "01700000000",
  };
}

function createEmptyWorkspaceStore(): WorkspaceStore {
  const saEnv = getEnvAdminProfileDefaults();
  const envAdminSecret = String(process.env.ADMIN_SECRET_PASS || "").trim();
  const envEmailVer = process.env.ADMIN_EMAIL_VERIFIED === "true" || (Boolean(process.env.ADMIN_EMAIL) && process.env.ADMIN_EMAIL !== "admin@example.com");
  const envPhoneVer = process.env.ADMIN_PHONE_VERIFIED === "true";
  return {
    adminUsername: saEnv.username,
    adminPassHash: "",
    adminPassEnvDigest: "",
    adminTwoFactor: undefined,
    adminProfile: { name: saEnv.name, email: saEnv.email, phone: saEnv.phone, pic: "" },
    adminEmailVerified: envEmailVer,
    adminEmailVerifiedAt: envEmailVer ? Date.now() : 0,
    adminPhoneVerified: envPhoneVer,
    adminPhoneVerifiedAt: envPhoneVer ? Date.now() : 0,
    verificationChallenges: {},
    nextUserId: 2,
    accounts: [],
    workspaces: {},
    superAdminMeta: {},
    globalRules: {
      signupPolicy: "trial7",
      maintenanceMode: false,
      ...(envAdminSecret ? { adminSecretPass: envAdminSecret } : {}),
    },
    webhookPayments: [],
    webhookLogs: [],
    subscriptionConfig: createDefaultSubscriptionConfig(),
    subscriptionRequests: [],
    coupons: [],
    saasReferrals: [],
    announcements: [],
    trustedAdminIps: [],
    rememberSessions: [],
    liveUpdateStatus: createDefaultLiveUpdateStatus(),
    lastDeployedBuildHash: "",
    webhookSecret: crypto.randomBytes(24).toString("hex"),
    sessionSigningSecret: crypto.randomBytes(32).toString("hex"),
    platformTrash: [],
    portals: {},
    portalOrders: [],
    portalPayments: [],
    portalMessages: [],
    portalApprovals: [],
    pushSubscriptions: [],
    nativePushDevices: [],
    nativePushAlerts: [],
    serverMetaMonitorState: {},
    clientIntakeLinks: {},
    clientIntakes: [],
  };
}

function normalizeWorkspaceStore(raw?: Partial<WorkspaceStore> | null): { loaded: WorkspaceStore; hadSessionSecret: boolean } {
  const base = createEmptyWorkspaceStore();
  if (!raw || typeof raw !== "object") {
    return { loaded: base, hadSessionSecret: true };
  }
  const hasSubCfg = Boolean(raw.subscriptionConfig && typeof raw.subscriptionConfig === "object");
  const rawRules = raw.globalRules && typeof raw.globalRules === "object" ? { ...raw.globalRules } : { ...base.globalRules };
  const legacyMasterPin = typeof rawRules.masterPin === "string" ? rawRules.masterPin.trim() : "";
  const legacyReqPin = rawRules.requireDeletePin;
  delete rawRules.masterPin;
  delete rawRules.requireDeletePin;
  delete rawRules.deleteSecretPin;
  if (process.env.ADMIN_SECRET_PASS && !rawRules.adminSecretPass) {
    rawRules.adminSecretPass = String(process.env.ADMIN_SECRET_PASS).trim();
  }
  if (!hasSubCfg && (!rawRules.signupPolicy || rawRules.signupPolicy === "open")) {
    rawRules.signupPolicy = "trial7";
  }
  const rawSaMeta = raw.superAdminMeta && typeof raw.superAdminMeta === "object" ? { ...raw.superAdminMeta } : {};
  const saCond = rawSaMeta.conditions && typeof rawSaMeta.conditions === "object"
    ? { ...(rawSaMeta.conditions as Record<string, unknown>) }
    : {};
  if (legacyMasterPin && !saCond.masterPin) saCond.masterPin = legacyMasterPin;
  if (legacyReqPin !== undefined && saCond.requireDeletePin === undefined) saCond.requireDeletePin = Boolean(legacyReqPin);
  if (Object.keys(saCond).length) rawSaMeta.conditions = saCond;
  const now = Date.now();
  const validSessions = Array.isArray(raw.rememberSessions)
    ? raw.rememberSessions.filter((s) => s && typeof s.tokenHash === "string" && Number(s.exp) > now).slice(0, 150)
    : [];
  const hasSessionSecret = typeof raw.sessionSigningSecret === "string" && raw.sessionSigningSecret.length >= 32;
  const accounts = Array.isArray(raw.accounts)
    ? raw.accounts.map((a) => ({
        ...a,
        referralCode: typeof a.referralCode === "string" && a.referralCode.trim()
          ? a.referralCode.trim().toUpperCase()
          : generateReferralCode(Number(a.userNumber) || 2, a.username || ""),
      }))
    : [];
  const saEnv = getEnvAdminProfileDefaults();
  const cleanAdminUname = typeof raw.adminUsername === "string" ? raw.adminUsername.trim().toLowerCase() : "admin";
  const resolvedAdminUname = /^[a-z0-9._-]{3,40}$/.test(cleanAdminUname) ? cleanAdminUname : "admin";
  const loaded: WorkspaceStore = {
    adminUsername: resolvedAdminUname === "admin" && saEnv.username !== "admin" ? saEnv.username : resolvedAdminUname,
    adminPassHash: typeof raw.adminPassHash === "string" ? raw.adminPassHash : "",
    adminPassEnvDigest: typeof raw.adminPassEnvDigest === "string" ? raw.adminPassEnvDigest : "",
    adminTwoFactor: raw.adminTwoFactor && typeof raw.adminTwoFactor === "object" ? raw.adminTwoFactor : undefined,
    adminProfile: (() => {
      const p = raw.adminProfile && typeof raw.adminProfile === "object" ? { ...raw.adminProfile } : { ...base.adminProfile };
      if ((!p.name || String(p.name).trim() === "Super Admin") && saEnv.name !== "Super Admin") {
        p.name = saEnv.name;
      }
      if ((!p.email || String(p.email).trim().toLowerCase() === "admin@example.com") && saEnv.email !== "admin@example.com") {
        p.email = saEnv.email;
      }
      if ((!p.phone || String(p.phone).trim() === "01700000000") && saEnv.phone !== "01700000000") {
        p.phone = saEnv.phone;
      }
      return p;
    })(),
    adminEmailVerified: Boolean(raw.adminEmailVerified) || process.env.ADMIN_EMAIL_VERIFIED === "true" || (Boolean(process.env.ADMIN_EMAIL) && process.env.ADMIN_EMAIL !== "admin@example.com"),
    adminEmailVerifiedAt: Number(raw.adminEmailVerifiedAt) || (process.env.ADMIN_EMAIL_VERIFIED === "true" || Boolean(process.env.ADMIN_EMAIL) ? 1700000000000 : 0),
    adminPhoneVerified: Boolean(raw.adminPhoneVerified) || process.env.ADMIN_PHONE_VERIFIED === "true",
    adminPhoneVerifiedAt: Number(raw.adminPhoneVerifiedAt) || (process.env.ADMIN_PHONE_VERIFIED === "true" ? 1700000000000 : 0),
    verificationChallenges: raw.verificationChallenges && typeof raw.verificationChallenges === "object" ? raw.verificationChallenges : {},
    nextUserId: Number(raw.nextUserId) || 2,
    accounts,
    workspaces: raw.workspaces && typeof raw.workspaces === "object" ? raw.workspaces : {},
    superAdminMeta: rawSaMeta,
    globalRules: rawRules,
    webhookPayments: Array.isArray(raw.webhookPayments) ? raw.webhookPayments : [],
    webhookLogs: Array.isArray(raw.webhookLogs) ? raw.webhookLogs.slice(0, 120) : [],
    subscriptionConfig: normalizeSubscriptionConfig(raw.subscriptionConfig),
    subscriptionRequests: Array.isArray(raw.subscriptionRequests) ? raw.subscriptionRequests : [],
    coupons: Array.isArray(raw.coupons) ? raw.coupons : [],
    saasReferrals: Array.isArray(raw.saasReferrals) ? raw.saasReferrals.slice(0, 400) : [],
    announcements: Array.isArray(raw.announcements) ? raw.announcements.slice(0, 50) : [],
    trustedAdminIps: Array.isArray(raw.trustedAdminIps) ? raw.trustedAdminIps.map(x => String(x || "").trim()).filter(Boolean).slice(0, 30) : [],
    rememberSessions: validSessions,
    liveUpdateStatus: normalizeLiveUpdateStatus(raw.liveUpdateStatus),
    lastDeployedBuildHash: typeof raw.lastDeployedBuildHash === "string" ? raw.lastDeployedBuildHash : "",
    webhookSecret: typeof raw.webhookSecret === "string" && raw.webhookSecret.length >= 16 ? raw.webhookSecret : base.webhookSecret,
    sessionSigningSecret: hasSessionSecret ? String(raw.sessionSigningSecret) : base.sessionSigningSecret,
    platformTrash: Array.isArray(raw.platformTrash) ? raw.platformTrash.slice(0, 25) : [],
    portals: raw.portals && typeof raw.portals === "object" ? raw.portals : {},
    portalOrders: Array.isArray(raw.portalOrders) ? raw.portalOrders.slice(0, 500) : [],
    portalPayments: Array.isArray(raw.portalPayments) ? raw.portalPayments.slice(0, 500) : [],
    portalMessages: Array.isArray(raw.portalMessages) ? raw.portalMessages.slice(0, 1000) : [],
    portalApprovals: Array.isArray(raw.portalApprovals) ? raw.portalApprovals.slice(0, 500) : [],
    vapidKeys: raw.vapidKeys && typeof raw.vapidKeys === "object" && typeof raw.vapidKeys.publicKey === "string" && typeof raw.vapidKeys.privateKey === "string"
      ? {
          publicKey: String(raw.vapidKeys.publicKey).trim(),
          privateKey: String(raw.vapidKeys.privateKey).trim(),
          subject: String(raw.vapidKeys.subject || "mailto:admin@adshisabpro.local").trim(),
        }
      : undefined,
    pushSubscriptions: Array.isArray(raw.pushSubscriptions)
      ? raw.pushSubscriptions
          .filter((s) => s && typeof s.endpoint === "string" && s.keys && typeof s.keys.p256dh === "string" && typeof s.keys.auth === "string")
          .slice(0, 500)
      : [],
    nativePushDevices: Array.isArray(raw.nativePushDevices)
      ? raw.nativePushDevices
          .filter((d) => d && typeof d.userId === "string" && typeof d.workspaceKey === "string")
          .slice(0, 300)
      : [],
    nativePushAlerts: Array.isArray(raw.nativePushAlerts)
      ? raw.nativePushAlerts
          .filter((a) => a && typeof a.id === "string" && Number.isFinite(Number(a.ts)) && Number(a.ts) > now - 7 * 86400000)
          .slice(0, 250)
      : [],
    serverMetaMonitorState: raw.serverMetaMonitorState && typeof raw.serverMetaMonitorState === "object" ? raw.serverMetaMonitorState : {},
    clientIntakeLinks: raw.clientIntakeLinks && typeof raw.clientIntakeLinks === "object" ? raw.clientIntakeLinks : {},
    clientIntakes: Array.isArray(raw.clientIntakes)
      ? raw.clientIntakes
          .filter((i) => i && typeof i.id === "string" && typeof i.workspaceKey === "string" && typeof i.name === "string" && typeof i.phone === "string")
          .slice(0, 500)
      : [],
  };
  return { loaded, hadSessionSecret: hasSessionSecret };
}

let hadWorkspaceFileOnBoot = false;
function loadWorkspaceStore(): WorkspaceStore {
  try {
    if (fs.existsSync(WORKSPACE_FILE)) {
      hadWorkspaceFileOnBoot = true;
      localStoreUpdatedAt = Math.max(localStoreUpdatedAt, Math.trunc(fs.statSync(WORKSPACE_FILE).mtimeMs));
      const raw = JSON.parse(fs.readFileSync(WORKSPACE_FILE, "utf8")) as Partial<WorkspaceStore>;
      const { loaded, hadSessionSecret } = normalizeWorkspaceStore(raw);
      if (!hadSessionSecret) {
        try { fs.writeFileSync(WORKSPACE_FILE, JSON.stringify(loaded), "utf8"); } catch { /* ignore */ }
      }
      return loaded;
    }
  } catch {
    // ignore corrupt file
  }
  return createEmptyWorkspaceStore();
}

const workspaceStore: WorkspaceStore = loadWorkspaceStore();
function getSessionSigningSecret(): string {
  const envSec = String(process.env.SESSION_SECRET || "").trim();
  if (envSec) return envSec;
  if (!workspaceStore.sessionSigningSecret) {
    workspaceStore.sessionSigningSecret = crypto.randomBytes(32).toString("hex");
  }
  return workspaceStore.sessionSigningSecret;
}
function ensureVapidKeys(): { publicKey: string; privateKey: string; subject: string } {
  const envPub = String(process.env.VAPID_PUBLIC_KEY || "").trim();
  const envPriv = String(process.env.VAPID_PRIVATE_KEY || "").trim();
  const envSub = String(process.env.VAPID_SUBJECT || "mailto:admin@adshisabpro.local").trim();
  if (envPub && envPriv) {
    webPush.setVapidDetails(envSub, envPub, envPriv);
    return { publicKey: envPub, privateKey: envPriv, subject: envSub };
  }
  if (!workspaceStore.vapidKeys?.publicKey || !workspaceStore.vapidKeys?.privateKey) {
    const generated = webPush.generateVAPIDKeys();
    workspaceStore.vapidKeys = {
      publicKey: generated.publicKey,
      privateKey: generated.privateKey,
      subject: envSub,
    };
    persistWorkspaceStore();
  }
  const v = workspaceStore.vapidKeys;
  webPush.setVapidDetails(v.subject || envSub, v.publicKey, v.privateKey);
  return v;
}
function validatePushSubscriptionInput(raw: unknown): { endpoint: string; keys: { p256dh: string; auth: string } } | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const endpointUrl = isSafeExternalHttpsUrl(String(obj.endpoint || ""));
  const keys = obj.keys && typeof obj.keys === "object" ? (obj.keys as Record<string, unknown>) : null;
  const p256dh = String(keys?.p256dh || "").trim();
  const auth = String(keys?.auth || "").trim();
  if (!endpointUrl || !p256dh || !auth || p256dh.length > 512 || auth.length > 256) return null;
  return { endpoint: endpointUrl.toString(), keys: { p256dh, auth } };
}
function recordNativePushAlert(
  targets: {
    superAdmins?: boolean;
    usernames?: string[];
    userIds?: string[];
    workspaceKeys?: string[];
    excludeUsernames?: string[];
    excludeUserIds?: string[];
    prefKey?: "payment" | "lowCard" | "login";
    allUsers?: boolean;
  },
  payload: { title: string; body: string; url?: string; tag?: string }
): void {
  const now = Date.now();
  const minTs = now - 7 * 86400000;
  if (!Array.isArray(workspaceStore.nativePushAlerts)) workspaceStore.nativePushAlerts = [];
  const item: NativePushAlertItem = {
    id: `na_${now.toString(36)}_${crypto.randomBytes(3).toString("hex")}`,
    ts: now,
    title: String(payload.title || "Ads হিসাব ম্যানেজার Pro").slice(0, 100),
    body: String(payload.body || "").slice(0, 240),
    url: payload.url || "./",
    tag: payload.tag || `ads-hisab-${now}`,
    superAdmins: Boolean(targets.superAdmins),
    usernames: (targets.usernames || []).map((u) => String(u || "").trim().toLowerCase()).filter(Boolean),
    userIds: (targets.userIds || []).map((u) => String(u || "").trim()).filter(Boolean),
    workspaceKeys: (targets.workspaceKeys || []).map((w) => String(w || "").trim()).filter(Boolean),
    excludeUsernames: (targets.excludeUsernames || []).map((u) => String(u || "").trim().toLowerCase()).filter(Boolean),
    excludeUserIds: (targets.excludeUserIds || []).map((u) => String(u || "").trim()).filter(Boolean),
    prefKey: targets.prefKey,
    allUsers: Boolean(targets.allUsers),
  };
  workspaceStore.nativePushAlerts = [
    item,
    ...workspaceStore.nativePushAlerts.filter((a) => a && Number(a.ts) > minTs),
  ].slice(0, 250);
  persistWorkspaceStore();
}
function matchesNativeAlertForClaims(
  alert: NativePushAlertItem,
  claims: AuthSessionClaims,
  wKey: string,
  prefs?: { payment?: boolean; lowCard?: boolean; login?: boolean }
): boolean {
  const uname = String(claims.username || "").trim().toLowerCase();
  const uid = String(claims.id || "").trim();
  const saUser = String(workspaceStore.adminUsername || process.env.ADMIN_USERNAME || "admin").trim().toLowerCase();
  if (uname && Array.isArray(alert.excludeUsernames) && alert.excludeUsernames.includes(uname)) return false;
  if (uid && Array.isArray(alert.excludeUserIds) && alert.excludeUserIds.includes(uid)) return false;
  if (alert.prefKey && prefs && prefs[alert.prefKey] === false) return false;
  const isSuper = claims.role === "super_admin" || uid === "legacy-super-admin" || uname === "admin" || (saUser && uname === saUser);
  if (alert.allUsers) return true;
  if (alert.superAdmins && isSuper) return true;
  if (Array.isArray(alert.usernames) && alert.usernames.length && (alert.usernames.includes(uname) || (alert.usernames.includes("admin") && isSuper))) return true;
  if (Array.isArray(alert.userIds) && alert.userIds.length && alert.userIds.includes(uid)) return true;
  if (Array.isArray(alert.workspaceKeys) && alert.workspaceKeys.length && alert.workspaceKeys.includes(wKey)) return true;
  return false;
}
async function sendPushToTargets(
  targets: {
    superAdmins?: boolean;
    usernames?: string[];
    userIds?: string[];
    workspaceKeys?: string[];
    excludeUsernames?: string[];
    excludeUserIds?: string[];
    prefKey?: "payment" | "lowCard" | "login";
    allUsers?: boolean;
  },
  payload: { title: string; body: string; url?: string; tag?: string }
): Promise<{ sent: number; failed: number }> {
  recordNativePushAlert(targets, payload);
  const subs = Array.isArray(workspaceStore.pushSubscriptions) ? workspaceStore.pushSubscriptions : [];
  if (!subs.length) return { sent: 0, failed: 0 };
  ensureVapidKeys();
  const wantUsernames = new Set((targets.usernames || []).map((u) => String(u || "").trim().toLowerCase()).filter(Boolean));
  const wantUserIds = new Set((targets.userIds || []).map((u) => String(u || "").trim()).filter(Boolean));
  const wantWorkspaces = new Set((targets.workspaceKeys || []).map((w) => String(w || "").trim()).filter(Boolean));
  const exUsernames = new Set((targets.excludeUsernames || []).map((u) => String(u || "").trim().toLowerCase()).filter(Boolean));
  const exUserIds = new Set((targets.excludeUserIds || []).map((u) => String(u || "").trim()).filter(Boolean));
  const saUser = String(workspaceStore.adminUsername || process.env.ADMIN_USERNAME || "admin").trim().toLowerCase();

  const seenEndpoints = new Set<string>();
  const matched = subs.filter((s) => {
    if (!s || !s.endpoint || seenEndpoints.has(s.endpoint)) return false;
    const uname = String(s.username || "").trim().toLowerCase();
    const uid = String(s.userId || "").trim();
    if (uname && exUsernames.has(uname)) return false;
    if (uid && exUserIds.has(uid)) return false;
    if (targets.prefKey && s.prefs && s.prefs[targets.prefKey] === false) return false;
    const isSuperSub = s.role === "super_admin" || uid === "legacy-super-admin" || uname === "admin" || (saUser && uname === saUser);
    let hit = Boolean(targets.allUsers);
    if (!hit && targets.superAdmins && isSuperSub) hit = true;
    if (!hit && wantUsernames.size && (wantUsernames.has(uname) || (wantUsernames.has("admin") && isSuperSub))) hit = true;
    if (!hit && wantUserIds.size && wantUserIds.has(uid)) hit = true;
    if (!hit && wantWorkspaces.size && wantWorkspaces.has(String(s.workspaceKey || ""))) hit = true;
    if (hit) seenEndpoints.add(s.endpoint);
    return hit;
  });

  if (!matched.length) return { sent: 0, failed: 0 };
  const bodyJson = JSON.stringify({
    title: String(payload.title || "Ads হিসাব ম্যানেজার Pro").slice(0, 100),
    body: String(payload.body || "").slice(0, 240),
    url: payload.url || "./",
    tag: payload.tag || `ads-hisab-${Date.now()}`,
  });
  let sent = 0;
  let failed = 0;
  const deadEndpoints = new Set<string>();
  await Promise.allSettled(
    matched.map(async (s) => {
      try {
        await webPush.sendNotification(
          { endpoint: s.endpoint, keys: { p256dh: s.keys.p256dh, auth: s.keys.auth } },
          bodyJson,
          { TTL: 86400 }
        );
        sent++;
      } catch (err: unknown) {
        failed++;
        const statusCode = (err && typeof err === "object" && "statusCode" in err) ? Number((err as { statusCode?: number }).statusCode) : 0;
        if (statusCode === 404 || statusCode === 410) {
          deadEndpoints.add(s.endpoint);
        }
      }
    })
  );
  if (deadEndpoints.size > 0 && Array.isArray(workspaceStore.pushSubscriptions)) {
    workspaceStore.pushSubscriptions = workspaceStore.pushSubscriptions.filter((s) => !deadEndpoints.has(s.endpoint));
    persistWorkspaceStore();
  }
  return { sent, failed };
}
let saveWorkspaceTimer: ReturnType<typeof setTimeout> | null = null;
function persistWorkspaceStore() {
  localStoreUpdatedAt = Date.now();
  if (saveWorkspaceTimer) clearTimeout(saveWorkspaceTimer);
  saveWorkspaceTimer = setTimeout(() => {
    try {
      fs.writeFileSync(WORKSPACE_FILE, JSON.stringify(workspaceStore), "utf8");
    } catch {
      // ignore disk write errors
    }
  }, 250);
  if (typeof scheduleCloudStoreBackup === "function") {
    scheduleCloudStoreBackup();
  }
}

const FIREBASE_SERVER_STORE_NODE = "ads_hisab_server_store_v1.json";
const CLOUD_STORE_SALT = "ads-hisab-server-store-v1-salt";
const cloudSyncState = {
  enabled: false,
  encrypted: false,
  lastSyncAt: 0,
  lastHydratedAt: 0,
  lastError: "",
  unsafeToOverwrite: false,
  inFlight: false,
  pending: false,
  dirty: false,
  warnedMissingKey: false,
  hydrateCompleted: false,
};
let saveCloudBackupTimer: ReturnType<typeof setTimeout> | null = null;

function getValidatedFirebaseStoreEndpoint(): { baseUrl: string; fetchUrl: string; host: string } | null {
  const raw = String(process.env.FIREBASE_DB_URL || "").trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    const host = parsed.hostname.toLowerCase();
    if (!host || net.isIP(host) !== 0 || host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) {
      return null;
    }
    const isFirebaseHost = host.endsWith(".firebaseio.com") || host.endsWith(".firebasedatabase.app");
    if (!isFirebaseHost) return null;
    const baseUrl = `https://${host}${parsed.port ? `:${parsed.port}` : ""}`;
    const secret = String(process.env.FIREBASE_DB_SECRET || "").trim();
    const fetchUrl = `${baseUrl}/${FIREBASE_SERVER_STORE_NODE}${secret ? `?auth=${encodeURIComponent(secret)}` : ""}`;
    return { baseUrl, fetchUrl, host };
  } catch {
    return null;
  }
}

function getCloudPassphraseCandidates(): string[] {
  const raw = [
    process.env.CLOUD_BACKUP_KEY,
    process.env.SESSION_SECRET,
    process.env.ADMIN_PASSCODE,
    process.env.FIREBASE_DB_SECRET,
  ];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const clean = String(item || "").trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

function getCloudBackupPassphrase(): string {
  return getCloudPassphraseCandidates()[0] || "";
}

function encryptCloudEnvelope(payload: { storeUpdatedAt: number; workspaceStore: WorkspaceStore; communityStore: CommunityStore }, passphrase: string) {
  const key = crypto.scryptSync(passphrase, CLOUD_STORE_SALT, 32);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const plaintext = JSON.stringify(payload);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    v: 1,
    encrypted: true,
    storeUpdatedAt: payload.storeUpdatedAt,
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
    data: encrypted.toString("base64"),
  };
}

function decryptCloudEnvelope(
  envelope: Record<string, unknown>,
  candidates: string[],
): { storeUpdatedAt?: number; workspaceStore?: Partial<WorkspaceStore>; communityStore?: Partial<CommunityStore> } | null {
  if (!envelope || envelope.encrypted !== true) return null;
  const ivB64 = typeof envelope.iv === "string" ? envelope.iv : "";
  const tagB64 = typeof envelope.tag === "string" ? envelope.tag : "";
  const dataB64 = typeof envelope.data === "string" ? envelope.data : "";
  if (!ivB64 || !tagB64 || !dataB64) return null;
  const iv = Buffer.from(ivB64, "base64");
  const tag = Buffer.from(tagB64, "base64");
  const encrypted = Buffer.from(dataB64, "base64");
  for (const passphrase of candidates) {
    try {
      const key = crypto.scryptSync(passphrase, CLOUD_STORE_SALT, 32);
      const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
      decipher.setAuthTag(tag);
      const plainBuf = Buffer.concat([decipher.update(encrypted), decipher.final()]);
      const parsed = JSON.parse(plainBuf.toString("utf8")) as {
        storeUpdatedAt?: number;
        workspaceStore?: Partial<WorkspaceStore>;
        communityStore?: Partial<CommunityStore>;
      };
      if (parsed && typeof parsed === "object") return parsed;
    } catch {
      // try next passphrase candidate
    }
  }
  return null;
}

async function pushStoresToFirebaseCloud(forceDiskFlush = false): Promise<{ ok: boolean; skipped?: boolean; reason?: string; syncedAt?: number }> {
  const endpoint = getValidatedFirebaseStoreEndpoint();
  if (!endpoint) {
    cloudSyncState.enabled = false;
    return { ok: false, skipped: true, reason: "FIREBASE_DB_URL not configured or invalid" };
  }
  cloudSyncState.enabled = true;
  const passphrase = getCloudBackupPassphrase();
  if (!passphrase) {
    cloudSyncState.encrypted = false;
    cloudSyncState.lastError = "Missing encryption key";
    if (!cloudSyncState.warnedMissingKey) {
      cloudSyncState.warnedMissingKey = true;
      console.warn("[CloudStore] Skipping Firebase server backup: set SESSION_SECRET, ADMIN_PASSCODE, or CLOUD_BACKUP_KEY.");
    }
    return { ok: false, skipped: true, reason: "Missing encryption secret" };
  }
  cloudSyncState.encrypted = true;
  const storeIsEffectivelyEmpty = workspaceStore.accounts.length === 0 && !workspaceStore.adminPassHash && Object.keys(workspaceStore.workspaces || {}).length === 0 && !workspaceStore.adminProfile?.agencyName && !workspaceStore.adminProfile?.agencyLogoUrl;
  if (!forceDiskFlush && !cloudSyncState.hydrateCompleted) {
    return { ok: false, skipped: true, reason: "Waiting for initial cloud hydrate" };
  }
  if (!forceDiskFlush && cloudSyncState.unsafeToOverwrite && storeIsEffectivelyEmpty) {
    return { ok: false, skipped: true, reason: `Blocked empty overwrite (${cloudSyncState.lastError || "cloud hydrate incomplete"})` };
  }
  if (cloudSyncState.inFlight) {
    cloudSyncState.pending = true;
    return { ok: true, skipped: true, reason: "Sync queued" };
  }
  cloudSyncState.inFlight = true;
  if (forceDiskFlush) {
    try { fs.writeFileSync(WORKSPACE_FILE, JSON.stringify(workspaceStore), "utf8"); } catch { /* ignore */ }
    try { fs.writeFileSync(COMMUNITY_FILE, JSON.stringify(communityStore), "utf8"); } catch { /* ignore */ }
  }
  const syncTs = Math.max(localStoreUpdatedAt || 0, Date.now());
  localStoreUpdatedAt = syncTs;
  try {
    const envelope = encryptCloudEnvelope({
      storeUpdatedAt: syncTs,
      workspaceStore,
      communityStore,
    }, passphrase);
    const resp = await fetch(endpoint.fetchUrl, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(envelope),
      signal: AbortSignal.timeout(15000),
    });
    if (!resp.ok) {
      cloudSyncState.lastError = `HTTP ${resp.status}`;
      return { ok: false, reason: cloudSyncState.lastError };
    }
    cloudSyncState.lastSyncAt = syncTs;
    cloudSyncState.lastError = "";
    cloudSyncState.dirty = false;
    return { ok: true, syncedAt: syncTs };
  } catch (err: unknown) {
    cloudSyncState.lastError = err instanceof Error && err.name === "TimeoutError" ? "Timeout" : "Network error";
    return { ok: false, reason: cloudSyncState.lastError };
  } finally {
    cloudSyncState.inFlight = false;
    if (cloudSyncState.pending) {
      cloudSyncState.pending = false;
      setTimeout(() => { void pushStoresToFirebaseCloud(false); }, 400);
    }
  }
}

function scheduleCloudStoreBackup() {
  cloudSyncState.dirty = true;
  const endpoint = getValidatedFirebaseStoreEndpoint();
  if (!endpoint) {
    cloudSyncState.enabled = false;
    return;
  }
  cloudSyncState.enabled = true;
  cloudSyncState.encrypted = Boolean(getCloudBackupPassphrase());
  if (!cloudSyncState.hydrateCompleted) return;
  if (saveCloudBackupTimer) clearTimeout(saveCloudBackupTimer);
  saveCloudBackupTimer = setTimeout(() => {
    saveCloudBackupTimer = null;
    void pushStoresToFirebaseCloud(false);
  }, 1500);
}

async function flushCloudStoreBackupBestEffort(): Promise<void> {
  if (saveCloudBackupTimer) {
    clearTimeout(saveCloudBackupTimer);
    saveCloudBackupTimer = null;
  }
  if (!getValidatedFirebaseStoreEndpoint()) return;
  if (!cloudSyncState.dirty && cloudSyncState.lastSyncAt >= localStoreUpdatedAt) return;
  await Promise.race([
    pushStoresToFirebaseCloud(false),
    new Promise<void>((resolve) => setTimeout(resolve, 2000)),
  ]);
}

function getActiveWebhookSecret(): string {
  const envSec = String(process.env.PAYMENT_WEBHOOK_SECRET || "").trim();
  if (envSec) return envSec;
  if (!workspaceStore.webhookSecret || workspaceStore.webhookSecret.length < 16) {
    workspaceStore.webhookSecret = crypto.randomBytes(24).toString("hex");
    persistWorkspaceStore();
  }
  return workspaceStore.webhookSecret;
}

function isSslCommerzConfigured(): boolean {
  return Boolean(String(process.env.SSLCOMMERZ_STORE_ID || "").trim() && String(process.env.SSLCOMMERZ_STORE_PASS || "").trim());
}

function normalizePhone11(raw: string): string {
  const digits = String(raw || "").replace(/\D+/g, "");
  return digits.length >= 10 ? digits.slice(-10) : "";
}

const initialBuildHash = getAppBuildHash(true);
function syncBuildHashUpdateStatus(persistOnChange = true) {
  if (workspaceStore.lastDeployedBuildHash && workspaceStore.lastDeployedBuildHash !== initialBuildHash) {
    if (workspaceStore.liveUpdateStatus.stage === "updating") {
      workspaceStore.liveUpdateStatus = {
        stage: "ready",
        message: "New update deployed successfully! Reload to apply latest features.",
        versionLabel: cachedPkgVersion,
        reloadEpoch: Math.max(1, Number(workspaceStore.liveUpdateStatus.reloadEpoch) || 1) + 1,
        screenLock: false,
        updateMode: workspaceStore.liveUpdateStatus.updateMode === "force" ? "force" : "optional",
        changelog: String(workspaceStore.liveUpdateStatus.changelog || "").slice(0, 600),
        targetBuildHash: initialBuildHash,
        updatedAt: Date.now(),
        updatedBy: "system",
      };
    } else if (workspaceStore.liveUpdateStatus.stage === "ready") {
      workspaceStore.liveUpdateStatus = {
        ...workspaceStore.liveUpdateStatus,
        targetBuildHash: initialBuildHash,
        versionLabel: cachedPkgVersion,
      };
    }
    workspaceStore.lastDeployedBuildHash = initialBuildHash;
    if (persistOnChange) persistWorkspaceStore();
  } else if (!workspaceStore.lastDeployedBuildHash) {
    workspaceStore.lastDeployedBuildHash = initialBuildHash;
  }
}

async function hydrateStoresFromFirebaseCloud(): Promise<void> {
  const endpoint = getValidatedFirebaseStoreEndpoint();
  if (!endpoint) {
    cloudSyncState.enabled = false;
    cloudSyncState.hydrateCompleted = true;
    return;
  }
  cloudSyncState.enabled = true;
  const candidates = getCloudPassphraseCandidates();
  cloudSyncState.encrypted = candidates.length > 0;
  try {
    const resp = await fetch(endpoint.fetchUrl, { method: "GET", signal: AbortSignal.timeout(10000) });
    if (!resp.ok) {
      cloudSyncState.lastError = `HTTP ${resp.status}`;
      cloudSyncState.unsafeToOverwrite = true;
      console.warn(`[CloudStore] Firebase RTDB hydrate failed (${cloudSyncState.lastError}). Check FIREBASE_DB_URL / FIREBASE_DB_SECRET / RTDB rules.`);
      return;
    }
    const raw = (await resp.json()) as Record<string, unknown> | null;
    if (!raw || typeof raw !== "object") {
      cloudSyncState.unsafeToOverwrite = false;
      const hasLocalData = Boolean(workspaceStore.adminPassHash || workspaceStore.accounts.length > 0 || communityStore.posts.length > 0);
      if (hasLocalData && candidates.length > 0) {
        scheduleCloudStoreBackup();
      }
      return;
    }
    let decoded: { storeUpdatedAt?: number; workspaceStore?: Partial<WorkspaceStore>; communityStore?: Partial<CommunityStore> } | null = null;
    if (raw.encrypted === true) {
      decoded = decryptCloudEnvelope(raw, candidates);
      if (!decoded) {
        cloudSyncState.lastError = "Decrypt failed";
        cloudSyncState.unsafeToOverwrite = true;
        console.warn("[CloudStore] Could not decrypt Firebase server backup with current environment keys.");
        return;
      }
    } else if (process.env.ALLOW_UNENCRYPTED_CLOUD_BACKUP === "true" && (raw.workspaceStore || raw.communityStore)) {
      decoded = raw as { storeUpdatedAt?: number; workspaceStore?: Partial<WorkspaceStore>; communityStore?: Partial<CommunityStore> };
    } else {
      cloudSyncState.lastError = "Unsupported envelope";
      cloudSyncState.unsafeToOverwrite = true;
      return;
    }

    const remoteTs = Number(decoded.storeUpdatedAt || raw.storeUpdatedAt) || 0;
    const remoteWs = decoded.workspaceStore;
    const remoteCm = decoded.communityStore;
    const remoteHasData = Boolean(
      (remoteWs && (
        remoteWs.adminPassHash ||
        (Array.isArray(remoteWs.accounts) && remoteWs.accounts.length > 0) ||
        Object.keys(remoteWs.workspaces || {}).length > 0 ||
        Boolean(remoteWs.adminProfile && (remoteWs.adminProfile.agencyName || remoteWs.adminProfile.agencyLogoUrl))
      )) ||
      (remoteCm && ((Array.isArray(remoteCm.posts) && remoteCm.posts.length > 0) || (Array.isArray(remoteCm.chat) && remoteCm.chat.length > 0)))
    );
    const localHasWorkspaces = Object.keys(workspaceStore.workspaces || {}).length > 0;
    const localHasAgency = Boolean(workspaceStore.adminProfile?.agencyName || workspaceStore.adminProfile?.agencyLogoUrl);
    const localHasRealData = workspaceStore.accounts.length > 0 || localHasWorkspaces || localHasAgency;
    const localDiskEmpty = !hadWorkspaceFileOnBoot || (!workspaceStore.adminPassHash && !localHasRealData) || !localHasRealData;

    if (remoteHasData && (localDiskEmpty || remoteTs > localStoreUpdatedAt)) {
      if (remoteWs && typeof remoteWs === "object") {
        const { loaded } = normalizeWorkspaceStore(remoteWs);
        Object.assign(workspaceStore, loaded);
      }
      if (remoteCm && typeof remoteCm === "object") {
        const normalizedCm = normalizeCommunityStore(remoteCm);
        Object.assign(communityStore, normalizedCm);
      }
      syncBuildHashUpdateStatus(false);
      localStoreUpdatedAt = Math.max(remoteTs, Date.now());
      try { fs.writeFileSync(WORKSPACE_FILE, JSON.stringify(workspaceStore), "utf8"); } catch { /* ignore */ }
      try { fs.writeFileSync(COMMUNITY_FILE, JSON.stringify(communityStore), "utf8"); } catch { /* ignore */ }
      cloudSyncState.lastHydratedAt = Date.now();
      cloudSyncState.lastSyncAt = remoteTs || Date.now();
      cloudSyncState.lastError = "";
      cloudSyncState.unsafeToOverwrite = false;
      console.log(`[CloudStore] Restored server stores from encrypted Firebase backup (${workspaceStore.accounts.length} accounts, ${Object.keys(workspaceStore.workspaces || {}).length} workspaces).`);
    } else {
      cloudSyncState.lastSyncAt = Math.max(cloudSyncState.lastSyncAt, remoteTs);
      cloudSyncState.lastError = "";
      cloudSyncState.unsafeToOverwrite = false;
      if (localHasRealData && localStoreUpdatedAt > remoteTs && candidates.length > 0) {
        scheduleCloudStoreBackup();
      }
    }
  } catch (err: unknown) {
    cloudSyncState.lastError = err instanceof Error && err.name === "TimeoutError" ? "Timeout" : "Network error";
    cloudSyncState.unsafeToOverwrite = true;
    console.warn(`[CloudStore] Firebase RTDB hydrate error (${cloudSyncState.lastError}).`);
  } finally {
    cloudSyncState.hydrateCompleted = true;
  }
}

function hashLegacyClientPass(str: string): string {
  const s = String(str || "");
  let h1 = 0x811c9dc5;
  let h2 = 0x1000193;
  for (let i = 0; i < s.length; i++) {
    h1 ^= s.charCodeAt(i);
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= s.charCodeAt(i) + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return "h1_" + (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");
}

function verifyLegacyClientPass(plain: string, storedLegacyHash: string): boolean {
  const clean = String(storedLegacyHash || "").trim();
  if (!clean) return false;
  if (clean.startsWith("h1_")) return timingSafeStrEqual(hashLegacyClientPass(plain), clean);
  return timingSafeStrEqual(String(plain || ""), clean);
}

function hashServerPass(plain: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(String(plain || ""), salt, 64).toString("hex");
  return `sc1$${salt}$${derived}`;
}

function verifyServerPass(plain: string, storedHash: string): boolean {
  const parts = String(storedHash || "").split("$");
  if (parts.length !== 3 || parts[0] !== "sc1") return false;
  const [, salt, hex] = parts;
  try {
    const derived = crypto.scryptSync(String(plain || ""), salt, 64);
    const target = Buffer.from(hex, "hex");
    if (derived.length !== target.length) return false;
    return crypto.timingSafeEqual(derived, target);
  } catch {
    return false;
  }
}

function timingSafeStrEqual(a: string, b: string): boolean {
  const ba = Buffer.from(String(a || ""), "utf8");
  const bb = Buffer.from(String(b || ""), "utf8");
  if (ba.length !== bb.length || ba.length === 0) return false;
  return crypto.timingSafeEqual(ba, bb);
}

interface AuthSessionClaims {
  id: string;
  username: string;
  role: string;
  name: string;
  iat: number;
  exp: number;
}

function signAuthToken(claims: Omit<AuthSessionClaims, "iat" | "exp">): string {
  const now = Date.now();
  const payload: AuthSessionClaims = {
    ...claims,
    iat: now,
    exp: now + 7 * 24 * 60 * 60 * 1000,
  };
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto.createHmac("sha256", getSessionSigningSecret()).update(body).digest("base64url");
  return `${body}.${sig}`;
}

function verifyAuthToken(token: string): AuthSessionClaims | null {
  try {
    const [body, sig] = String(token || "").split(".");
    if (!body || !sig) return null;
    const expected = crypto.createHmac("sha256", getSessionSigningSecret()).update(body).digest("base64url");
    if (!timingSafeStrEqual(sig, expected)) return null;
    const claims = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as AuthSessionClaims;
    if (!claims || !claims.username || Date.now() > Number(claims.exp || 0)) return null;
    const revTs = Number(communityStore.moderation.revokedUsers[claims.username.toLowerCase()] || 0);
    if (revTs > 0 && claims.iat <= revTs && claims.role !== "super_admin") return null;
    return claims;
  } catch {
    return null;
  }
}

function extractBearer(req: express.Request): AuthSessionClaims | null {
  const auth = String(req.headers.authorization || "");
  if (!auth.toLowerCase().startsWith("bearer ")) return null;
  return verifyAuthToken(auth.slice(7).trim());
}

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(str: string): Buffer {
  const clean = String(str || "").toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function get2faCipherKey(): Buffer {
  return crypto.createHash("sha256").update(`totp:${getSessionSigningSecret()}`).digest();
}

function encrypt2faSecret(secretBase32: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", get2faCipherKey(), iv);
  const enc = Buffer.concat([cipher.update(secretBase32, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("hex")}.${tag.toString("hex")}.${enc.toString("hex")}`;
}

function decrypt2faSecret(encStr: string): string {
  const parts = String(encStr || "").split(".");
  if (parts.length !== 3) return "";
  try {
    const iv = Buffer.from(parts[0], "hex");
    const tag = Buffer.from(parts[1], "hex");
    const data = Buffer.from(parts[2], "hex");
    const decipher = crypto.createDecipheriv("aes-256-gcm", get2faCipherKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  } catch {
    return "";
  }
}

function computeHotp(secretBase32: string, counter: number): string {
  const key = base32Decode(secretBase32);
  if (!key.length) return "";
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac("sha1", key).update(msg).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code = ((hmac[offset] & 0x7f) << 24)
    | ((hmac[offset + 1] & 0xff) << 16)
    | ((hmac[offset + 2] & 0xff) << 8)
    | (hmac[offset + 3] & 0xff);
  return String(code % 1000000).padStart(6, "0");
}

function verifyTotpCode(secretBase32: string, rawCode: string, window = 1): boolean {
  const code = String(rawCode || "").replace(/[\s-]+/g, "");
  if (!/^\d{6}$/.test(code) || !secretBase32) return false;
  const step = Math.floor(Date.now() / 30000);
  for (let delta = -window; delta <= window; delta++) {
    const expected = computeHotp(secretBase32, step + delta);
    if (expected && timingSafeStrEqual(code, expected)) return true;
  }
  return false;
}

function normalizeRecoveryCode(raw: string): string {
  return String(raw || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function hashRecoveryCode(raw: string): string {
  return crypto.createHash("sha256").update(`rc:${normalizeRecoveryCode(raw)}`).digest("hex");
}

function generateRecoveryCodes(count = 6): string[] {
  const codes: string[] = [];
  for (let i = 0; i < count; i++) {
    const hex = crypto.randomBytes(4).toString("hex").toUpperCase();
    codes.push(`${hex.slice(0, 4)}-${hex.slice(4, 8)}`);
  }
  return codes;
}

function verifyTwoFactorForConfig(cfg: TwoFactorConfig | undefined, rawCode: string): { valid: boolean; consumedRecovery?: boolean } {
  if (!cfg?.enabled) return { valid: true };
  const cleaned = String(rawCode || "").trim();
  if (!cleaned) return { valid: false };
  const secret = decrypt2faSecret(cfg.secretEnc);
  if (secret && verifyTotpCode(secret, cleaned, 2)) {
    return { valid: true };
  }
  const rcNorm = normalizeRecoveryCode(cleaned);
  if (rcNorm.length >= 6 && Array.isArray(cfg.recoveryHashes)) {
    const targetHash = hashRecoveryCode(rcNorm);
    const idx = cfg.recoveryHashes.findIndex((h) => timingSafeStrEqual(h, targetHash));
    if (idx !== -1) {
      cfg.recoveryHashes.splice(idx, 1);
      return { valid: true, consumedRecovery: true };
    }
  }
  return { valid: false };
}

function sanitizeProfileMediaUrl(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const val = raw.trim();
  if (!val) return "";
  if (/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(val) && val.length <= 450000) {
    return val;
  }
  if (/^https?:\/\/\S+$/i.test(val) && val.length <= 1024) {
    return val;
  }
  return "";
}

function sanitizeWebsiteUrl(raw: unknown): string {
  if (typeof raw !== "string") return "";
  let val = raw.trim();
  if (!val || val.length > 300) return "";
  if (/^(?:javascript|data|vbscript|file):/i.test(val)) return "";
  if (!/^https?:\/\//i.test(val)) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9.-]*\.[a-zA-Z]{2,}(?:[/:?#].*)?$/.test(val)) return "";
    val = `https://${val}`;
  }
  try {
    const parsed = new URL(val);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    return parsed.href;
  } catch {
    return "";
  }
}

function stripSecretFieldsFromGlobalRules(rules?: Record<string, unknown> | null): Record<string, unknown> {
  const copy = rules && typeof rules === "object" ? { ...rules } : {};
  delete copy.masterPin;
  delete copy.requireDeletePin;
  delete copy.deleteSecretPin;
  delete copy.adminSecretPass;
  return copy;
}

function sanitizeAccountForClient(acc: ServerAccount): Record<string, unknown> {
  const { passwordHash: _omit, twoFactor, deleteSecretPin: _delSecret, requireDeletePin: _reqDelSecret, ...safe } = acc;
  const owner = acc.ownerAccountId ? workspaceStore.accounts.find((a) => a.id === acc.ownerAccountId) : undefined;
  const subCount = !acc.ownerAccountId && acc.role === "user"
    ? workspaceStore.accounts.filter((a) => a.ownerAccountId === acc.id).length
    : 0;
  return {
    ...safe,
    ownerAccountId: acc.ownerAccountId || "",
    ownerUsername: owner?.username || "",
    ownerName: owner?.name || "",
    isSubAccount: Boolean(acc.ownerAccountId),
    isMasterTeam: !acc.ownerAccountId && (acc.role === "admin" || acc.role === "staff" || acc.role === "super_admin"),
    subAccountCount: subCount,
    statusReason: String(acc.statusReason || ""),
    statusUpdatedAt: Number(acc.statusUpdatedAt || 0),
    statusUpdatedBy: String(acc.statusUpdatedBy || ""),
    perms: acc.permissions || null,
    plan: owner ? (owner.plan || acc.plan || "Trial") : acc.plan,
    expiryDate: owner ? (owner.expiryDate ?? acc.expiryDate ?? "") : acc.expiryDate,
    subscriptionBypass: Boolean(owner ? owner.subscriptionBypass : acc.subscriptionBypass),
    pic: String(acc.pic || ""),
    coverPic: String(acc.coverPic || ""),
    bio: String(acc.bio || ""),
    website: sanitizeWebsiteUrl(acc.website || ""),
    agencyName: String(acc.agencyName || owner?.agencyName || ""),
    agencyTagline: String(acc.agencyTagline || owner?.agencyTagline || ""),
    agencyWebsite: sanitizeWebsiteUrl(acc.agencyWebsite || owner?.agencyWebsite || ""),
    agencyLogoUrl: String(acc.agencyLogoUrl || owner?.agencyLogoUrl || ""),
    agencyCoverUrl: String(acc.agencyCoverUrl || owner?.agencyCoverUrl || ""),
    referralCode: acc.referralCode || generateReferralCode(acc.userNumber || 2, acc.username),
    emailVerified: Boolean(acc.emailVerified),
    emailVerifiedAt: Number(acc.emailVerifiedAt || 0),
    phoneVerified: Boolean(acc.phoneVerified),
    phoneVerifiedAt: Number(acc.phoneVerifiedAt || 0),
    phoneVerifyRequestedAt: Number(acc.phoneVerifyRequestedAt || 0),
    twoFactorEnabled: Boolean(twoFactor?.enabled),
    twoFactorRecoveryRemaining: Array.isArray(twoFactor?.recoveryHashes) ? twoFactor.recoveryHashes.length : 0,
  };
}

const REMEMBER_COOKIE_NAME = "ads_hisab_session";
const REMEMBER_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const EPHEMERAL_COOKIE_TTL_MS = 12 * 60 * 60 * 1000;

function hashRememberToken(rawToken: string): string {
  return crypto.createHash("sha256").update(String(rawToken || "")).digest("hex");
}

function parseCookieHeader(req: express.Request, targetName: string): string {
  const header = String(req.headers.cookie || "");
  if (!header) return "";
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const k = part.slice(0, eq).trim();
    if (k === targetName) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch {
        return part.slice(eq + 1).trim();
      }
    }
  }
  return "";
}

function isSameOriginCookieRequest(req: express.Request): boolean {
  const customHdr = String(req.headers["x-requested-with"] || "").trim().toLowerCase();
  const origin = String(req.headers.origin || "").trim();
  const hostCandidates = new Set<string>();
  const addCandidates = (raw: unknown) => {
    String(raw || "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
      .forEach((h) => {
        hostCandidates.add(h);
        hostCandidates.add(h.replace(/:\d+$/, ""));
      });
  };
  addCandidates(req.headers["x-forwarded-host"]);
  addCandidates(req.headers.host);
  if (origin) {
    try {
      const u = new URL(origin);
      const originHost = u.host.toLowerCase();
      const originHostname = u.hostname.toLowerCase();
      if (!hostCandidates.size || (!hostCandidates.has(originHost) && !hostCandidates.has(originHostname))) {
        return false;
      }
    } catch {
      return false;
    }
  }
  return customHdr === "xmlhttprequest" || Boolean(origin && hostCandidates.size > 0);
}

function setRememberCookieHeader(req: express.Request, res: express.Response, rawToken: string, maxAgeSec?: number) {
  const isHttps = req.secure || String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase() === "https";
  const attrs = isHttps
    ? "HttpOnly; Secure; SameSite=None; Partitioned; Path=/"
    : "HttpOnly; SameSite=Lax; Path=/";
  const base = `${REMEMBER_COOKIE_NAME}=${encodeURIComponent(rawToken)}; ${attrs}`;
  const cookieStr = typeof maxAgeSec === "number" ? `${base}; Max-Age=${Math.max(0, Math.floor(maxAgeSec))}` : base;
  res.setHeader("Set-Cookie", cookieStr);
}

function pruneAndSaveSession(rec: RememberSessionRecord) {
  const now = Date.now();
  workspaceStore.rememberSessions = [
    rec,
    ...(workspaceStore.rememberSessions || []).filter((s) => s && s.exp > now && s.tokenHash !== rec.tokenHash),
  ].slice(0, 150);
  persistWorkspaceStore();
}

function issueRememberCookie(
  req: express.Request,
  res: express.Response,
  acc: { id: string; username: string; role: string },
  rememberMe: boolean
) {
  const existingRaw = parseCookieHeader(req, REMEMBER_COOKIE_NAME);
  if (existingRaw) {
    const oldHash = hashRememberToken(existingRaw);
    workspaceStore.rememberSessions = (workspaceStore.rememberSessions || []).filter((s) => s.tokenHash !== oldHash);
  }
  const rawToken = crypto.randomBytes(32).toString("hex");
  const now = Date.now();
  const ttlMs = rememberMe ? REMEMBER_TTL_MS : EPHEMERAL_COOKIE_TTL_MS;
  pruneAndSaveSession({
    tokenHash: hashRememberToken(rawToken),
    userId: acc.id,
    username: acc.username,
    role: acc.role,
    rememberMe,
    createdAt: now,
    exp: now + ttlMs,
  });
  setRememberCookieHeader(req, res, rawToken, rememberMe ? Math.floor(REMEMBER_TTL_MS / 1000) : undefined);
}

function clearRememberCookie(req: express.Request, res: express.Response) {
  const existingRaw = parseCookieHeader(req, REMEMBER_COOKIE_NAME);
  if (existingRaw) {
    const oldHash = hashRememberToken(existingRaw);
    const prevLen = (workspaceStore.rememberSessions || []).length;
    workspaceStore.rememberSessions = (workspaceStore.rememberSessions || []).filter((s) => s.tokenHash !== oldHash);
    if (workspaceStore.rememberSessions.length !== prevLen) persistWorkspaceStore();
  }
  setRememberCookieHeader(req, res, "", 0);
}

function revokeUserRememberSessions(opts: { userId?: string; username?: string; excludeAdmin?: boolean }) {
  const prev = workspaceStore.rememberSessions || [];
  const uLower = String(opts.username || "").trim().toLowerCase();
  const next = prev.filter((s) => {
    if (opts.userId && s.userId === opts.userId) return false;
    if (uLower && String(s.username || "").toLowerCase() === uLower) return false;
    if (opts.excludeAdmin && s.role !== "super_admin" && s.userId !== "legacy-super-admin") return false;
    return true;
  });
  if (next.length !== prev.length) {
    workspaceStore.rememberSessions = next;
    persistWorkspaceStore();
  }
}

function getEnvAdminDigest(): string {
  const envPass = String(process.env.ADMIN_PASSCODE || "");
  return envPass ? crypto.createHash("sha256").update(envPass).digest("hex") : "";
}

function getSuperAdminUsername(): string {
  const raw = String(workspaceStore.adminUsername || "admin").trim().toLowerCase();
  return /^[a-z0-9._-]{3,40}$/.test(raw) ? raw : "admin";
}

function isSuperAdminReservedUsername(u: string): boolean {
  const clean = String(u || "").trim().toLowerCase();
  return clean === "admin" || clean === getSuperAdminUsername();
}

function isSuperAdminPasswordConfigured(): boolean {
  return Boolean(workspaceStore.adminPassHash || process.env.ADMIN_PASSCODE);
}

function verifySuperAdminPassword(plain: string): { valid: boolean; envOverrideSync?: boolean } {
  const envPass = String(process.env.ADMIN_PASSCODE || "");
  const envDigest = getEnvAdminDigest();
  const envChangedOverride = Boolean(
    envPass &&
    workspaceStore.adminPassHash &&
    workspaceStore.adminPassEnvDigest &&
    workspaceStore.adminPassEnvDigest !== envDigest
  );
  if (envChangedOverride) {
    return { valid: timingSafeStrEqual(plain, envPass), envOverrideSync: true };
  }
  if (workspaceStore.adminPassHash) {
    return { valid: verifyServerPass(plain, workspaceStore.adminPassHash) };
  }
  if (envPass) {
    return { valid: timingSafeStrEqual(plain, envPass) };
  }
  return { valid: false };
}

function buildSuperAdminAccountPayload() {
  const masterAg = (workspaceStore.workspaces?.master as Record<string, unknown> | undefined)?.agency as Record<string, unknown> | undefined;
  return {
    id: "legacy-super-admin",
    username: getSuperAdminUsername(),
    name: String(workspaceStore.adminProfile?.name || "Super Admin"),
    email: String(workspaceStore.adminProfile?.email || "admin@example.com"),
    phone: String(workspaceStore.adminProfile?.phone || "01700000000"),
    pic: String(workspaceStore.adminProfile?.pic || ""),
    coverPic: String(workspaceStore.adminProfile?.coverPic || ""),
    bio: String(workspaceStore.adminProfile?.bio || ""),
    website: sanitizeWebsiteUrl(workspaceStore.adminProfile?.website || ""),
    agencyName: String(workspaceStore.adminProfile?.agencyName || masterAg?.name || ""),
    agencyTagline: String(workspaceStore.adminProfile?.agencyTagline || masterAg?.tagline || ""),
    agencyWebsite: sanitizeWebsiteUrl(workspaceStore.adminProfile?.agencyWebsite || masterAg?.website || ""),
    agencyLogoUrl: sanitizeProfileMediaUrl(workspaceStore.adminProfile?.agencyLogoUrl || masterAg?.logoUrl || ""),
    agencyCoverUrl: sanitizeProfileMediaUrl(workspaceStore.adminProfile?.agencyCoverUrl || masterAg?.coverUrl || ""),
    role: "super_admin",
    userNumber: 1,
    status: "active",
    referralCode: "ADMIN",
    emailVerified: Boolean(workspaceStore.adminEmailVerified || process.env.ADMIN_EMAIL_VERIFIED === "true" || (Boolean(process.env.ADMIN_EMAIL) && process.env.ADMIN_EMAIL !== "admin@example.com")),
    emailVerifiedAt: Number(workspaceStore.adminEmailVerifiedAt || (process.env.ADMIN_EMAIL_VERIFIED === "true" || Boolean(process.env.ADMIN_EMAIL) ? 1700000000000 : 0)),
    phoneVerified: Boolean(workspaceStore.adminPhoneVerified || process.env.ADMIN_PHONE_VERIFIED === "true"),
    phoneVerifiedAt: Number(workspaceStore.adminPhoneVerifiedAt || (process.env.ADMIN_PHONE_VERIFIED === "true" ? 1700000000000 : 0)),
    twoFactorEnabled: Boolean(workspaceStore.adminTwoFactor?.enabled),
    twoFactorRecoveryRemaining: Array.isArray(workspaceStore.adminTwoFactor?.recoveryHashes)
      ? workspaceStore.adminTwoFactor.recoveryHashes.length
      : 0,
  };
}

function buildPublicProfilesList() {
  const verifiedSet = new Set((communityStore.moderation?.verifiedUsers || []).map((u) => String(u || "").trim().toLowerCase()));
  const posts = Array.isArray(communityStore.posts) ? communityStore.posts : [];
  const rawList: Array<{ profile: Record<string, unknown>; internalScore: number; orderTie: number }> = [];

  const getWsMetrics = (ws: Record<string, unknown> | undefined) => {
    const customers = Array.isArray(ws?.customers) ? ws!.customers : [];
    const works = Array.isArray(ws?.works) ? ws!.works : [];
    let usdTotal = 0;
    for (const w of works) {
      if (w && typeof w === "object") {
        const u = Number((w as Record<string, unknown>).usd || 0);
        if (Number.isFinite(u) && u > 0) usdTotal += u;
      }
    }
    return {
      clientsCount: customers.length,
      worksCount: works.length,
      usdTotal,
    };
  };

  const getCommunityScore = (uname: string) => {
    const uPosts = posts.filter((p) => String(p.authorUsername || "").trim().toLowerCase() === uname);
    const reactions = uPosts.reduce(
      (s, p) => s + Object.values(p.reactions || {}).reduce((a, b) => a + (Array.isArray(b) ? b.length : 0), 0),
      0
    );
    return (uPosts.length * 18) + (reactions * 6);
  };

  const sa = buildSuperAdminAccountPayload();
  const saUname = String(sa.username || "admin").toLowerCase();
  const saVerified = verifiedSet.has(saUname) || verifiedSet.has("admin");
  const masterWs = workspaceStore.workspaces?.master as Record<string, unknown> | undefined;
  const masterMetrics = getWsMetrics(masterWs);
  const saLogins = Number(workspaceStore.superAdminMeta?.loginCount || 1);
  const saScore =
    (masterMetrics.clientsCount * 25) +
    (masterMetrics.worksCount * 12) +
    Math.min(500, Math.round(masterMetrics.usdTotal * 0.25)) +
    getCommunityScore(saUname) +
    (saVerified ? 120 : 0) +
    (sa.agencyLogoUrl ? 40 : 0) +
    (sa.agencyCoverUrl ? 40 : 0) +
    (sa.agencyName ? 30 : 0) +
    Math.min(80, saLogins * 2);

  rawList.push({
    internalScore: saScore,
    orderTie: 1,
    profile: {
      id: sa.id,
      username: saUname,
      name: sa.name,
      role: "super_admin",
      pic: sa.pic,
      coverPic: sa.coverPic,
      bio: sa.bio,
      website: sa.website,
      agencyName: sa.agencyName,
      agencyTagline: sa.agencyTagline,
      agencyWebsite: sa.agencyWebsite,
      agencyLogoUrl: sa.agencyLogoUrl,
      agencyCoverUrl: sa.agencyCoverUrl,
      verified: saVerified,
      isOwner: true,
      ownerUsername: "",
    },
  });

  let idxCounter = 2;
  for (const acc of workspaceStore.accounts || []) {
    if (!acc || acc.status === "suspended") continue;
    const uname = String(acc.username || "").trim().toLowerCase();
    if (!uname) continue;
    const owner = acc.ownerAccountId ? workspaceStore.accounts.find((a) => a.id === acc.ownerAccountId) : undefined;
    if (owner && owner.status === "suspended") continue;
    const wKey = acc.ownerAccountId
      ? `acc_${acc.ownerAccountId}`
      : (acc.role === "staff" || acc.role === "admin" ? "master" : `acc_${acc.id}`);
    const ws = workspaceStore.workspaces?.[wKey] as Record<string, unknown> | undefined;
    const wsAg = ws?.agency as Record<string, unknown> | undefined;
    const agName = String(acc.agencyName || owner?.agencyName || wsAg?.name || "").trim();
    const agTagline = String(acc.agencyTagline || owner?.agencyTagline || wsAg?.tagline || "").trim();
    const agWebsite = sanitizeWebsiteUrl(acc.agencyWebsite || owner?.agencyWebsite || wsAg?.website || "");
    const agLogoUrl = sanitizeProfileMediaUrl(acc.agencyLogoUrl || owner?.agencyLogoUrl || wsAg?.logoUrl || "");
    const agCoverUrl = sanitizeProfileMediaUrl(acc.agencyCoverUrl || owner?.agencyCoverUrl || wsAg?.coverUrl || "");
    const isVer = verifiedSet.has(uname);
    const isOwner = !acc.ownerAccountId && (acc.role === "user" || acc.role === "admin");
    const wsMetrics = getWsMetrics(ws);
    const wsWeight = acc.ownerAccountId ? 0.35 : 1;
    const accLogins = Number(acc.loginCount || 0);
    const score =
      Math.round((
        (wsMetrics.clientsCount * 25) +
        (wsMetrics.worksCount * 12) +
        Math.min(500, Math.round(wsMetrics.usdTotal * 0.25))
      ) * wsWeight) +
      getCommunityScore(uname) +
      (isVer ? 120 : 0) +
      (agLogoUrl ? 40 : 0) +
      (agCoverUrl ? 40 : 0) +
      (agName && agName !== "Ads Hisab Manager" && agName !== "Ads হিসাব ম্যানেজার" ? 30 : 0) +
      (isOwner ? 20 : 0) +
      Math.min(80, accLogins * 2);

    rawList.push({
      internalScore: score,
      orderTie: Number(acc.userNumber || idxCounter++),
      profile: {
        id: acc.id,
        username: uname,
        name: String(acc.name || uname),
        role: String(acc.role || "user"),
        pic: sanitizeProfileMediaUrl(acc.pic || ""),
        coverPic: sanitizeProfileMediaUrl(acc.coverPic || ""),
        bio: String(acc.bio || ""),
        website: sanitizeWebsiteUrl(acc.website || ""),
        agencyName: agName,
        agencyTagline: agTagline,
        agencyWebsite: agWebsite,
        agencyLogoUrl: agLogoUrl,
        agencyCoverUrl: agCoverUrl,
        verified: isVer,
        isOwner,
        ownerUsername: owner?.username ? String(owner.username).toLowerCase() : "",
      },
    });
  }

  rawList.sort((a, b) =>
    b.internalScore - a.internalScore ||
    Number(Boolean(b.profile.verified)) - Number(Boolean(a.profile.verified)) ||
    Number(Boolean(b.profile.isOwner)) - Number(Boolean(a.profile.isOwner)) ||
    a.orderTie - b.orderTie
  );

  const totalRanked = rawList.length;
  return rawList.map((entry, idx) => {
    const rank = idx + 1;
    const rankTier = rank === 1
      ? "Champion"
      : (rank <= 3 ? "Top Rank" : (rank <= Math.max(4, Math.ceil(totalRanked * 0.4)) ? "Rising" : "Active"));
    return {
      ...entry.profile,
      rank,
      totalRanked,
      rankTier,
    };
  });
}

function isEmailVerificationConfigured(): boolean {
  if (String(process.env.BREVO_API_KEY || "").trim()) {
    const sender = String(process.env.EMAIL_FROM || process.env.GMAIL_USER || process.env.SMTP_FROM || "").trim();
    if (sender) return true;
  }
  if (String(process.env.RESEND_API_KEY || "").trim()) return true;
  if (isSafeExternalHttpsUrl(process.env.EMAIL_WEBHOOK_URL || "")) return true;
  const gUser = String(process.env.GMAIL_USER || "").trim();
  const gPass = String(process.env.GMAIL_APP_PASSWORD || "").replace(/\s+/g, "");
  if (gUser && gPass) return true;
  const sHost = String(process.env.SMTP_HOST || "").trim();
  const sUser = String(process.env.SMTP_USER || "").trim();
  const sPass = String(process.env.SMTP_PASS || "").trim();
  return Boolean(sHost && sUser && sPass);
}

function formatWaIntlDigits(rawPhone: unknown): string {
  const digits = String(rawPhone || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.length === 11 && digits.startsWith("01")) return `88${digits}`;
  if (digits.length === 10 && digits.startsWith("1")) return `880${digits}`;
  return digits.length >= 11 ? digits : "";
}

function getAdminWhatsappNumber(): string {
  const stripPlaceholder = (p: string) => (p === "8801700000000" || p === "01700000000" ? "" : p);
  const candidates = [
    process.env.ADMIN_WHATSAPP,
    workspaceStore.adminProfile?.phone,
    (workspaceStore.workspaces?.master?.agency as Record<string, unknown> | undefined)?.phone,
  ];
  for (const c of candidates) {
    const clean = stripPlaceholder(formatWaIntlDigits(c));
    if (clean) return clean;
  }
  return "";
}

function getPhoneOtpGatewayConfig(): {
  kind: "wa_cloud" | "wa_webhook" | "sms";
  url?: URL;
  token?: string;
  phoneId?: string;
  senderId?: string;
} | null {
  const stripEnv = (v: unknown) => String(v || "").trim().replace(/^["']+|["']+$/g, "").trim();
  const waCloudToken = stripEnv(process.env.WA_CLOUD_TOKEN);
  const waCloudPhoneId = stripEnv(process.env.WA_CLOUD_PHONE_ID);
  if (waCloudToken && /^[0-9]{6,25}$/.test(waCloudPhoneId)) {
    return { kind: "wa_cloud", token: waCloudToken, phoneId: waCloudPhoneId };
  }
  const masterAgency = (workspaceStore.workspaces?.master?.agency as Record<string, unknown> | undefined) || {};
  const waUrl = isSafeExternalHttpsUrl(stripEnv(process.env.WA_API_URL) || stripEnv(masterAgency.waApiUrl));
  if (waUrl) {
    const waToken = stripEnv(process.env.WA_API_TOKEN) || stripEnv(masterAgency.waApiToken);
    return { kind: "wa_webhook", url: waUrl, token: waToken };
  }
  const smsUrl = isSafeExternalHttpsUrl(stripEnv(process.env.SMS_API_URL));
  if (smsUrl) {
    return {
      kind: "sms",
      url: smsUrl,
      token: stripEnv(process.env.SMS_API_KEY),
      senderId: stripEnv(process.env.SMS_SENDER_ID) || "AdsHisab",
    };
  }
  return null;
}

function isSmsVerificationConfigured(): boolean {
  return Boolean(getPhoneOtpGatewayConfig());
}

function hashVerificationOtp(userId: string, channel: "email" | "phone", target: string, code: string): string {
  return crypto
    .createHmac("sha256", getSessionSigningSecret())
    .update(`verify:${userId}:${channel}:${target}:${code}`)
    .digest("hex");
}

function maskEmailAddress(email: string): string {
  const parts = String(email || "").split("@");
  if (parts.length !== 2) return email;
  const [name, dom] = parts;
  const visible = name.length <= 2 ? name[0] || "*" : `${name.slice(0, 2)}***`;
  return `${visible}@${dom}`;
}

function maskPhoneNumber(phone: string): string {
  const clean = String(phone || "").replace(/\s+/g, "");
  if (clean.length <= 5) return clean;
  return `${clean.slice(0, 3)}****${clean.slice(-3)}`;
}

const DISPOSABLE_EMAIL_DOMAINS = new Set([
  "tempmail.com", "temp-mail.org", "temp-mail.io", "temp-mail.com", "temp-mail.ru", "tmpmail.org", "tmpmail.net", "mailinator.com",
  "guerrillamail.com", "guerrillamail.org", "guerrillamail.net", "guerrillamail.de", "guerrillamailblock.com", "sharklasers.com", "grr.la", "pokemail.net",
  "10minutemail.com", "10minutemail.net", "10minutemail.org", "yopmail.com", "yopmail.fr", "yopmail.net",
  "trashmail.com", "trashmail.net", "trashymail.com", "getnada.com", "nada.email", "fakeinbox.com", "maildrop.cc",
  "dispostable.com", "throwawaymail.com", "throwawayemailaddress.com", "mohmal.com", "mohmal.im", "emailondeck.com", "mintemail.com",
  "spam4.me", "burnermail.io", "mailnesia.com", "moakt.com", "fakemail.net", "crazymailing.com", "emailfake.com", "generator.email",
  "inboxbear.com", "mytemp.email", "tempmailo.com", "tempmail.plus", "spamgourmet.com", "tempail.com", "tempemail.net", "tempemail.com",
  "dropmail.me", "harakirimail.com", "mailcatch.com", "meltmail.com", "nowmymail.com", "mail.tm", "1secmail.com", "1secmail.org", "1secmail.net",
  "mailsac.com", "cmail.club", "tempr.email", "tmail.ws", "shitmail.me", "trash-mail.com", "trashemail.de",
  "spambox.us", "wegwerfemail.de", "wegwerfmail.de", "tempinbox.com", "discard.email", "mailpoof.com", "incognitomail.org",
  "example.com", "example.org", "example.net", "test.com", "fake.com", "invalid.com",
  "none.com", "noemail.com", "localhost", "mail.test", "fakemail.com", "fakegmail.com",
]);

const EMAIL_DOMAIN_TYPOS: Record<string, string> = {
  "gamil.com": "gmail.com",
  "gmial.com": "gmail.com",
  "gnail.com": "gmail.com",
  "gmaill.com": "gmail.com",
  "gmal.com": "gmail.com",
  "gmsil.com": "gmail.com",
  "gmai.com": "gmail.com",
  "gmail.co": "gmail.com",
  "gmail.om": "gmail.com",
  "gmail.con": "gmail.com",
  "gmail.cim": "gmail.com",
  "gmail.comm": "gmail.com",
  "yaho.com": "yahoo.com",
  "yhoo.com": "yahoo.com",
  "yahoo.con": "yahoo.com",
  "hotmal.com": "hotmail.com",
  "hotmial.com": "hotmail.com",
  "outlok.com": "outlook.com",
  "outllok.com": "outlook.com",
  "iclod.com": "icloud.com",
};

const FAKE_GMAIL_LOCAL_STEMS = new Set([
  "test", "test1", "test12", "test123", "test1234", "testing", "testmail", "testuser",
  "fake", "fake1", "fake12", "fake123", "fake1234", "fakegmail", "fakemail", "fakeuser",
  "fack", "fack1", "fack12", "fack123", "fackgmail", "fackmail",
  "dummy", "dummy1", "dummy12", "sample", "asdf", "asdfg", "asdfgh", "asdf12", "asdf123",
  "qwerty", "qwerty1", "123456", "1234567", "12345678", "123456789", "1234567890",
  "abcdef", "abcdefg", "noemail", "nobody", "none12", "null12", "user123", "admin12",
  "admin123", "demo123", "example", "temp123", "noreply",
]);

const FAKE_LOCAL_SUBSTR_RE = /(?:fake|fack|dummy|tempmail|throwaway|dispos|trashmail|notreal|noemail|noreply|testmail|testuser|testacc|demoacc|qwerty|asdfgh|zxcvbn|012345|123456|abcdef)/i;

let cachedFirebaseProjectId: string | null = null;
function getFirebaseProjectId(): string {
  if (cachedFirebaseProjectId !== null) return cachedFirebaseProjectId;
  try {
    const cfgPath = path.resolve(__dirname, "firebase-applet-config.json");
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, "utf8")) as { projectId?: unknown };
      const pid = String(parsed?.projectId || "").trim();
      if (pid && pid !== "remixed-project-id" && /^[a-z0-9-]+$/i.test(pid)) {
        cachedFirebaseProjectId = pid;
        return pid;
      }
    }
  } catch {
    // ignore invalid config
  }
  cachedFirebaseProjectId = "";
  return "";
}

let firebaseCertCache: { certs: Record<string, string>; expiresAt: number } = { certs: {}, expiresAt: 0 };
async function getFirebasePublicCerts(forceRefresh = false): Promise<Record<string, string>> {
  const now = Date.now();
  if (!forceRefresh && firebaseCertCache.expiresAt > now && Object.keys(firebaseCertCache.certs).length > 0) {
    return firebaseCertCache.certs;
  }
  const resp = await fetch("https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com", {
    signal: AbortSignal.timeout(6000),
  });
  if (!resp.ok) throw new Error(`Failed to fetch Google certificates (${resp.status})`);
  const certs = (await resp.json()) as Record<string, string>;
  const cc = String(resp.headers.get("cache-control") || "");
  const m = cc.match(/max-age=(\d+)/i);
  const ttlMs = m ? Math.max(60, Math.min(86400, Number(m[1]))) * 1000 : 3600 * 1000;
  firebaseCertCache = { certs, expiresAt: now + ttlMs };
  return certs;
}

async function verifyFirebaseGoogleIdToken(
  idToken: string,
  lang: AppLang
): Promise<{ ok: boolean; email: string; canonical: string; uid: string; name: string; error?: string }> {
  const projectId = getFirebaseProjectId();
  if (!projectId) {
    return { ok: false, email: "", canonical: "", uid: "", name: "", error: tSrv(lang, "Google ভেরিফিকেশন কনফিগার করা নেই।", "Google verification is not configured.") };
  }
  const parts = String(idToken || "").trim().split(".");
  if (parts.length !== 3) {
    return { ok: false, email: "", canonical: "", uid: "", name: "", error: tSrv(lang, "Google ভেরিফিকেশন টোকেনটি সঠিক নয়।", "Invalid Google verification token.") };
  }
  let header: { alg?: string; kid?: string };
  let payload: {
    aud?: string;
    iss?: string;
    sub?: string;
    exp?: number;
    iat?: number;
    auth_time?: number;
    email?: string;
    email_verified?: boolean;
    name?: string;
  };
  try {
    header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch {
    return { ok: false, email: "", canonical: "", uid: "", name: "", error: tSrv(lang, "Google টোকেন ডিকোড করা যায়নি।", "Could not decode Google verification token.") };
  }
  if (header.alg !== "RS256" || !header.kid) {
    return { ok: false, email: "", canonical: "", uid: "", name: "", error: tSrv(lang, "Google টোকেন স্বাক্ষর পদ্ধতি সঠিক নয়।", "Invalid Google token algorithm.") };
  }
  try {
    let certs = await getFirebasePublicCerts(false);
    if (!certs[header.kid]) certs = await getFirebasePublicCerts(true);
    const certPem = certs[header.kid];
    if (!certPem) {
      return { ok: false, email: "", canonical: "", uid: "", name: "", error: tSrv(lang, "Google যাচাই সার্টিফিকেট মেলেনি — আবার চেষ্টা করুন।", "Google signing certificate not found — please try again.") };
    }
    const verifier = crypto.createVerify("RSA-SHA256");
    verifier.update(`${parts[0]}.${parts[1]}`);
    const sigOk = verifier.verify(certPem, parts[2], "base64url");
    if (!sigOk) {
      return { ok: false, email: "", canonical: "", uid: "", name: "", error: tSrv(lang, "Google টোকেন সিগনেচার অবৈধ।", "Invalid Google token signature.") };
    }
  } catch {
    return { ok: false, email: "", canonical: "", uid: "", name: "", error: tSrv(lang, "Google সার্ভারের সাথে যাচাই করা যায়নি — আবার চেষ্টা করুন।", "Failed to verify with Google servers — please retry.") };
  }
  const nowSec = Math.floor(Date.now() / 1000);
  if (
    payload.aud !== projectId ||
    payload.iss !== `https://securetoken.google.com/${projectId}` ||
    typeof payload.sub !== "string" || !payload.sub || payload.sub.length > 128 ||
    typeof payload.exp !== "number" || payload.exp <= nowSec ||
    typeof payload.iat !== "number" || payload.iat > nowSec + 300
  ) {
    return { ok: false, email: "", canonical: "", uid: "", name: "", error: tSrv(lang, "Google যাচাই সেশনের মেয়াদ শেষ — আবার 'Google দিয়ে যাচাই করুন' চাপুন।", "Google verification session expired — please verify again.") };
  }
  const verifiedEmail = String(payload.email || "").trim().toLowerCase();
  if (payload.email_verified !== true || !verifiedEmail || !verifiedEmail.includes("@")) {
    return { ok: false, email: "", canonical: "", uid: "", name: "", error: tSrv(lang, "আপনার Google অ্যাকাউন্টের ইমেইল ভেরিফাইড নয়।", "Your Google account email is not verified.") };
  }
  const dom = verifiedEmail.slice(verifiedEmail.indexOf("@") + 1);
  if (DISPOSABLE_EMAIL_DOMAINS.has(dom)) {
    return { ok: false, email: "", canonical: "", uid: "", name: "", error: tSrv(lang, "টেম্পোরারি ইমেইল অনুমোদিত নয়।", "Temporary emails are not allowed.") };
  }
  return {
    ok: true,
    email: verifiedEmail,
    canonical: canonicalEmailKey(verifiedEmail),
    uid: payload.sub,
    name: String(payload.name || "").trim().slice(0, 80),
  };
}

function canonicalEmailKey(raw: string): string {
  const clean = String(raw || "").trim().toLowerCase();
  const at = clean.indexOf("@");
  if (at <= 0) return clean;
  let local = clean.slice(0, at);
  let dom = clean.slice(at + 1);
  if (dom === "googlemail.com") dom = "gmail.com";
  if (dom === "gmail.com") {
    const plus = local.indexOf("+");
    if (plus !== -1) local = local.slice(0, plus);
    local = local.replace(/\./g, "");
  }
  return `${local}@${dom}`;
}

function validateSignupEmailFormat(rawEmail: string, lang: AppLang): { ok: boolean; email: string; canonical: string; domain: string; error?: string } {
  const email = String(rawEmail || "").trim().toLowerCase().slice(0, 100);
  if (!email || !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(email) || email.includes("..")) {
    return { ok: false, email, canonical: email, domain: "", error: tSrv(lang, "সঠিক Gmail বা ইমেইল ঠিকানা লিখুন।", "Enter a valid Gmail or email address.") };
  }
  const at = email.indexOf("@");
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  if (EMAIL_DOMAIN_TYPOS[domain]) {
    const fix = EMAIL_DOMAIN_TYPOS[domain];
    return {
      ok: false,
      email,
      canonical: canonicalEmailKey(email),
      domain,
      error: tSrv(lang, `ইমেইল বানান ভুল — আপনি কি @${fix} লিখতে চেয়েছিলেন?`, `Email typo detected — did you mean @${fix}?`),
    };
  }
  if (DISPOSABLE_EMAIL_DOMAINS.has(domain) || DISPOSABLE_EMAIL_DOMAINS.has(domain.split(".").slice(-2).join("."))) {
    return {
      ok: false,
      email,
      canonical: canonicalEmailKey(email),
      domain,
      error: tSrv(lang, "ফেক বা টেম্পোরারি ইমেইল দিয়ে অ্যাকাউন্ট খোলা যাবে না — আসল Gmail দিন।", "Temporary or fake emails are not allowed — use a real Gmail."),
    };
  }
  if (domain === "gmail.com" || domain === "googlemail.com") {
    const baseLocal = local.split("+")[0];
    if (!/^[a-z0-9.]+$/.test(baseLocal) || baseLocal.startsWith(".") || baseLocal.endsWith(".")) {
      return {
        ok: false,
        email,
        canonical: canonicalEmailKey(email),
        domain,
        error: tSrv(lang, "সঠিক Gmail ঠিকানা দিন (Gmail-এ শুধু ইংরেজি অক্ষর, সংখ্যা ও ডট থাকে)।", "Enter a valid Gmail address (letters, numbers, and dots only)."),
      };
    }
    const stripped = baseLocal.replace(/\./g, "");
    if (stripped.length < 6 || stripped.length > 30) {
      return {
        ok: false,
        email,
        canonical: canonicalEmailKey(email),
        domain,
        error: tSrv(lang, "ফেক Gmail গ্রহণযোগ্য নয় — আসল Gmail অন্তত ৬ থেকে ৩০ অক্ষরের হতে হবে।", "Invalid Gmail — real Gmail usernames must be 6 to 30 characters."),
      };
    }
    if (/^(.)\1+$/.test(stripped) || /^\d+$/.test(stripped) || FAKE_GMAIL_LOCAL_STEMS.has(stripped) || FAKE_LOCAL_SUBSTR_RE.test(stripped)) {
      return {
        ok: false,
        email,
        canonical: canonicalEmailKey(email),
        domain,
        error: tSrv(lang, "ফেক বা ডামি Gmail ব্যবহার করা যাবে না — আপনার আসল Gmail দিন।", "Fake or dummy Gmail addresses are not allowed — enter your real Gmail."),
      };
    }
  }
  return { ok: true, email, canonical: canonicalEmailKey(email), domain };
}

async function hasRealMailServerMx(domain: string): Promise<boolean> {
  const dom = String(domain || "").trim().toLowerCase();
  if (!dom) return false;
  if (dom === "gmail.com" || dom === "googlemail.com") return true;
  try {
    const res = await Promise.race([
      dns.promises.resolveMx(dom),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 2500)),
    ]);
    if (res === null) return true; // DNS timeout fallback
    return Array.isArray(res) && res.length > 0 && Boolean(res[0]?.exchange);
  } catch (err: unknown) {
    const code = String((err as { code?: string })?.code || "");
    if (code === "ENOTFOUND" || code === "ENODATA" || code === "ENOTIMP" || code === "EBADNAME") return false;
    return true;
  }
}

interface CountryPhoneRule {
  code: string;
  dial: string;
  bn: string;
  en: string;
  min: number;
  max: number;
  allowZero?: boolean;
  zeroMin?: number;
  zeroMax?: number;
  pattern?: RegExp;
  hintBn?: string;
  hintEn?: string;
}

const COUNTRY_PHONE_RULES: Record<string, CountryPhoneRule> = {
  BD: { code: "BD", dial: "880", bn: "বাংলাদেশ", en: "Bangladesh", min: 10, max: 10, allowZero: true, zeroMin: 11, zeroMax: 11, pattern: /^1[3-9]\d{8}$/, hintBn: "013–019 দিয়ে শুরু ১১ সংখ্যার নম্বর", hintEn: "11 digits starting with 013–019" },
  IN: { code: "IN", dial: "91", bn: "ভারত", en: "India", min: 10, max: 10, pattern: /^[6-9]\d{9}$/, hintBn: "৬–৯ দিয়ে শুরু ১০ সংখ্যার নম্বর", hintEn: "10 digits starting with 6–9" },
  PK: { code: "PK", dial: "92", bn: "পাকিস্তান", en: "Pakistan", min: 10, max: 10, allowZero: true, zeroMin: 11, zeroMax: 11, pattern: /^3\d{9}$/, hintBn: "03 দিয়ে শুরু ১১ সংখ্যার নম্বর", hintEn: "10–11 digits starting with 03/3" },
  SA: { code: "SA", dial: "966", bn: "সৌদি আরব", en: "Saudi Arabia", min: 9, max: 9, allowZero: true, zeroMin: 10, zeroMax: 10, pattern: /^5\d{8}$/, hintBn: "5 দিয়ে শুরু ৯ সংখ্যার নম্বর", hintEn: "9 digits starting with 5" },
  AE: { code: "AE", dial: "971", bn: "সংযুক্ত আরব আমিরাত", en: "UAE", min: 9, max: 9, allowZero: true, zeroMin: 10, zeroMax: 10, pattern: /^5\d{8}$/, hintBn: "5 দিয়ে শুরু ৯ সংখ্যার নম্বর", hintEn: "9 digits starting with 5" },
  QA: { code: "QA", dial: "974", bn: "কাতার", en: "Qatar", min: 8, max: 8, pattern: /^[3567]\d{7}$/, hintBn: "৮ সংখ্যার নম্বর", hintEn: "8 digits" },
  KW: { code: "KW", dial: "965", bn: "কুয়েত", en: "Kuwait", min: 8, max: 8, pattern: /^[569]\d{7}$/, hintBn: "৮ সংখ্যার নম্বর", hintEn: "8 digits" },
  OM: { code: "OM", dial: "968", bn: "ওমান", en: "Oman", min: 8, max: 8, pattern: /^[79]\d{7}$/, hintBn: "৮ সংখ্যার নম্বর", hintEn: "8 digits" },
  BH: { code: "BH", dial: "973", bn: "বাহরাইন", en: "Bahrain", min: 8, max: 8, pattern: /^[36]\d{7}$/, hintBn: "৮ সংখ্যার নম্বর", hintEn: "8 digits" },
  MY: { code: "MY", dial: "60", bn: "মালয়েশিয়া", en: "Malaysia", min: 9, max: 10, allowZero: true, zeroMin: 10, zeroMax: 11, pattern: /^1\d{8,9}$/, hintBn: "৯–১০ সংখ্যার নম্বর (0 সহ ১০–১১)", hintEn: "9–10 digits (10–11 with 0)" },
  SG: { code: "SG", dial: "65", bn: "সিঙ্গাপুর", en: "Singapore", min: 8, max: 8, pattern: /^[89]\d{7}$/, hintBn: "8 বা 9 দিয়ে শুরু ৮ সংখ্যা", hintEn: "8 digits starting with 8 or 9" },
  US: { code: "US", dial: "1", bn: "যুক্তরাষ্ট্র", en: "USA", min: 10, max: 10, pattern: /^[2-9]\d{9}$/, hintBn: "১০ সংখ্যার নম্বর", hintEn: "10 digits" },
  CA: { code: "CA", dial: "1", bn: "কানাডা", en: "Canada", min: 10, max: 10, pattern: /^[2-9]\d{9}$/, hintBn: "১০ সংখ্যার নম্বর", hintEn: "10 digits" },
  GB: { code: "GB", dial: "44", bn: "যুক্তরাজ্য", en: "UK", min: 10, max: 10, allowZero: true, zeroMin: 11, zeroMax: 11, pattern: /^7\d{9}$/, hintBn: "7 দিয়ে শুরু ১০ সংখ্যা (0 সহ ১১)", hintEn: "10 digits starting with 7 (11 with 0)" },
  AU: { code: "AU", dial: "61", bn: "অস্ট্রেলিয়া", en: "Australia", min: 9, max: 9, allowZero: true, zeroMin: 10, zeroMax: 10, pattern: /^4\d{8}$/, hintBn: "4 দিয়ে শুরু ৯ সংখ্যা (0 সহ ১০)", hintEn: "9 digits starting with 4 (10 with 0)" },
  DE: { code: "DE", dial: "49", bn: "জার্মানি", en: "Germany", min: 10, max: 12, allowZero: true, zeroMin: 11, zeroMax: 13 },
  FR: { code: "FR", dial: "33", bn: "ফ্রান্স", en: "France", min: 9, max: 9, allowZero: true, zeroMin: 10, zeroMax: 10 },
  IT: { code: "IT", dial: "39", bn: "ইতালি", en: "Italy", min: 9, max: 10 },
  ES: { code: "ES", dial: "34", bn: "স্পেন", en: "Spain", min: 9, max: 9 },
  PT: { code: "PT", dial: "351", bn: "পর্তুগাল", en: "Portugal", min: 9, max: 9 },
  TR: { code: "TR", dial: "90", bn: "তুরস্ক", en: "Turkey", min: 10, max: 10, allowZero: true, zeroMin: 11, zeroMax: 11 },
  NP: { code: "NP", dial: "977", bn: "নেপাল", en: "Nepal", min: 10, max: 10, pattern: /^9\d{9}$/ },
  LK: { code: "LK", dial: "94", bn: "শ্রীলঙ্কা", en: "Sri Lanka", min: 9, max: 9, allowZero: true, zeroMin: 10, zeroMax: 10 },
  ID: { code: "ID", dial: "62", bn: "ইন্দোনেশিয়া", en: "Indonesia", min: 9, max: 12, allowZero: true, zeroMin: 10, zeroMax: 13 },
  TH: { code: "TH", dial: "66", bn: "থাইল্যান্ড", en: "Thailand", min: 9, max: 9, allowZero: true, zeroMin: 10, zeroMax: 10 },
  JP: { code: "JP", dial: "81", bn: "জাপান", en: "Japan", min: 10, max: 10, allowZero: true, zeroMin: 11, zeroMax: 11 },
  KR: { code: "KR", dial: "82", bn: "দক্ষিণ কোরিয়া", en: "South Korea", min: 9, max: 10, allowZero: true, zeroMin: 10, zeroMax: 11 },
};

function normalizePhoneMatchKey(raw: string): string {
  let d = String(raw || "").replace(/\D/g, "");
  if (!d) return "";
  if (d.length === 11 && d.startsWith("01")) d = `88${d}`;
  else if (d.length === 10 && /^1[3-9]/.test(d)) d = `880${d}`;
  return d;
}

function validateCountryPhoneNumber(
  rawPhone: string,
  countryCode: string,
  lang: AppLang
): { ok: boolean; e164: string; error?: string } {
  const cc = String(countryCode || "BD").toUpperCase();
  const rule = COUNTRY_PHONE_RULES[cc] || COUNTRY_PHONE_RULES.BD;
  let digits = String(rawPhone || "").replace(/\D/g, "");
  if (digits.startsWith(rule.dial) && digits.length > rule.min) {
    digits = digits.slice(rule.dial.length);
  }
  const hasLeadZero = Boolean(rule.allowZero && digits.startsWith("0"));
  const expectedMin = hasLeadZero ? (rule.zeroMin || rule.min + 1) : rule.min;
  const expectedMax = hasLeadZero ? (rule.zeroMax || rule.max + 1) : rule.max;
  const cName = lang === "en" ? rule.en : rule.bn;

  if (!digits) {
    return { ok: false, e164: "", error: tSrv(lang, `${cName} (+${rule.dial})-এর মোবাইল নম্বর দিন।`, `Enter a valid ${cName} (+${rule.dial}) mobile number.`) };
  }
  if (digits.length < expectedMin) {
    return {
      ok: false,
      e164: "",
      error: tSrv(
        lang,
        `নম্বরটি শর্ট (ছোট)! ${cName} (+${rule.dial})-এর জন্য কমপক্ষে ${expectedMin} সংখ্যার নম্বর দিন (এখন দিয়েছেন ${digits.length}টি)।`,
        `Number is too short! ${cName} (+${rule.dial}) requires at least ${expectedMin} digits (entered ${digits.length}).`
      ),
    };
  }
  if (digits.length > expectedMax) {
    return {
      ok: false,
      e164: "",
      error: tSrv(
        lang,
        `নম্বরটি বেশি বড়! ${cName} (+${rule.dial})-এর জন্য সর্বোচ্চ ${expectedMax} সংখ্যার নম্বর দিন।`,
        `Number is too long! ${cName} (+${rule.dial}) allows at most ${expectedMax} digits.`
      ),
    };
  }
  const national = hasLeadZero ? digits.slice(1) : digits;
  if (/^(\d)\1{7,}$/.test(national)) {
    return { ok: false, e164: "", error: tSrv(lang, "একই সংখ্যা বারবার দিয়ে ভুয়া নম্বর দেবেন না।", "Repeated fake digits are not allowed.") };
  }
  if (rule.pattern && !rule.pattern.test(national)) {
    return {
      ok: false,
      e164: "",
      error: tSrv(
        lang,
        `${cName} (+${rule.dial})-এর সঠিক ফরম্যাট দিন (${rule.hintBn || "সঠিক নম্বর"})।`,
        `Enter a valid ${cName} (+${rule.dial}) number (${rule.hintEn || "valid format"}).`
      ),
    };
  }
  return { ok: true, e164: `+${rule.dial}${national}` };
}

function getAppBrandTitle(lang: AppLang = "en", asciiSafe = false): string {
  const envBrand = String(process.env.APP_BRAND_NAME || "").trim();
  if (envBrand) return envBrand;
  return asciiSafe || lang === "en" ? "Ads Hisab Manager Pro" : "Ads হিসাব ম্যানেজার Pro";
}

function getPlatformIssuerName(lang: AppLang = "en"): string {
  const masterAgency = (workspaceStore.workspaces?.master as Record<string, unknown> | undefined)?.agency as Record<string, unknown> | undefined;
  const agName = String(masterAgency?.name || "").trim();
  if (agName && !/^ads\s+(?:hisab|হিসাব)(?:\s+manager|\s+ম্যানেজার)?(?:\s+pro)?$/i.test(agName)) {
    return agName;
  }
  return getAppBrandTitle(lang);
}

async function sendServerEmail(opts: {
  toEmail: string;
  subject: string;
  textBody: string;
  html: string;
  lang?: AppLang;
  metaCode?: string;
}): Promise<{ ok: boolean; error?: string }> {
  const lang = opts.lang || "en";
  const toEmail = String(opts.toEmail || "").trim();
  const subject = String(opts.subject || "").trim();
  const textBody = String(opts.textBody || "");
  const html = String(opts.html || "");
  const stripEnv = (v: unknown) => String(v || "").trim().replace(/^["']+|["']+$/g, "").trim();
  const gUser = stripEnv(process.env.GMAIL_USER);
  const gPass = stripEnv(process.env.GMAIL_APP_PASSWORD).replace(/\s+/g, "");
  const sHost = stripEnv(process.env.SMTP_HOST);
  const sPort = Number(process.env.SMTP_PORT || 587);
  const sUser = stripEnv(process.env.SMTP_USER);
  const sPass = stripEnv(process.env.SMTP_PASS);
  const brevoKey = stripEnv(process.env.BREVO_API_KEY);
  const resendKey = stripEnv(process.env.RESEND_API_KEY);
  const webhookUrl = isSafeExternalHttpsUrl(stripEnv(process.env.EMAIL_WEBHOOK_URL));
  const fromAddr = stripEnv(process.env.EMAIL_FROM || process.env.SMTP_FROM || gUser || sUser);
  const appTitle = getAppBrandTitle("en", true);

  // 1) Brevo HTTPS API (Port 443 — works on Render Free Tier with verified Gmail sender)
  if (brevoKey && fromAddr) {
    try {
      const resp = await fetch("https://api.brevo.com/v3/smtp/email", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "accept": "application/json",
          "api-key": brevoKey,
        },
        body: JSON.stringify({
          sender: { name: appTitle.replace(/"/g, ""), email: fromAddr },
          to: [{ email: toEmail }],
          subject,
          textContent: textBody,
          htmlContent: html,
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (resp.ok) return { ok: true };
      const errBody = await resp.text().catch(() => "");
      console.warn("[email] Brevo API failed:", resp.status, errBody.slice(0, 240));
      let brevoDetail = "";
      try {
        const parsed = JSON.parse(errBody) as { message?: string };
        brevoDetail = String(parsed?.message || "").slice(0, 140);
      } catch {
        brevoDetail = errBody.replace(/<[^>]*>/g, " ").trim().slice(0, 140);
      }
      if (/unrecognized IP|authorized IP|IP address/i.test(brevoDetail)) {
        return {
          ok: false,
          error: tSrv(
            lang,
            "Brevo নতুন সার্ভারের IP ব্লক করেছে — আপনার Gmail-এ Brevo-র পাঠানো 'Authorize IP' মেইল থেকে অনুমোদন দিন অথবা Brevo → Security → Authorized IPs অফ করুন।",
            `Brevo blocked server IP (${brevoDetail}). Check your Gmail for Brevo's IP alert or disable Authorized IPs in Brevo Security.`
          ),
        };
      }
      if (/not activated|yet activated|verify your account/i.test(brevoDetail)) {
        return {
          ok: false,
          error: tSrv(
            lang,
            "আপনার Brevo Transactional অ্যাকাউন্ট এখনও অ্যাক্টিভেট হয়নি — Brevo ড্যাশবোর্ডে গিয়ে অ্যাকাউন্ট অ্যাক্টিভেট করুন অথবা ফ্রি Google Apps Script (EMAIL_WEBHOOK_URL) ব্যবহার করুন।",
            `Your Brevo Transactional account is not activated yet (${brevoDetail}). Activate it in Brevo or use EMAIL_WEBHOOK_URL.`
          ),
        };
      }
      return {
        ok: false,
        error: tSrv(
          lang,
          `Brevo ত্রুটি (HTTP ${resp.status})${brevoDetail ? `: ${brevoDetail}` : ""} — BREVO_API_KEY ও EMAIL_FROM যাচাই করুন।`,
          `Brevo error (HTTP ${resp.status})${brevoDetail ? `: ${brevoDetail}` : ""} — check BREVO_API_KEY and EMAIL_FROM.`
        ),
      };
    } catch {
      return { ok: false, error: tSrv(lang, "Brevo ইমেইল সার্ভারে সংযোগ ব্যর্থ হয়েছে।", "Failed to connect to Brevo email API.") };
    }
  }

  // 2) Resend HTTPS API (Port 443 — works on Render Free Tier)
  if (resendKey) {
    const resendFrom = String(process.env.RESEND_FROM || process.env.EMAIL_FROM || "onboarding@resend.dev").trim();
    try {
      const resp = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${resendKey}`,
        },
        body: JSON.stringify({
          from: resendFrom,
          to: [toEmail],
          subject,
          text: textBody,
          html,
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (resp.ok) return { ok: true };
      const errBody = await resp.text().catch(() => "");
      console.warn("[email] Resend API failed:", resp.status, errBody.slice(0, 200));
      return {
        ok: false,
        error: tSrv(lang, `Resend ইমেইল API ত্রুটি (HTTP ${resp.status}) — RESEND_API_KEY / ডোমেইন যাচাই করুন।`, `Resend email API error (HTTP ${resp.status}) — verify RESEND_API_KEY / domain.`),
      };
    } catch {
      return { ok: false, error: tSrv(lang, "Resend ইমেইল সার্ভারে সংযোগ ব্যর্থ হয়েছে।", "Failed to connect to Resend email API.") };
    }
  }

  // 3) HTTPS Email Webhook (e.g. Google Apps Script Web App sending from user's own Gmail over HTTPS Port 443)
  if (webhookUrl) {
    try {
      const resp = await fetch(webhookUrl.toString(), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          to: toEmail,
          subject,
          text: textBody,
          html,
          ...(opts.metaCode ? { code: opts.metaCode } : {}),
          secret: String(process.env.EMAIL_WEBHOOK_SECRET || "").trim() || undefined,
        }),
        signal: AbortSignal.timeout(9000),
      });
      if (resp.ok || resp.status === 302) return { ok: true };
      return { ok: false, error: tSrv(lang, `ইমেইল ওয়েবহুক ত্রুটি (HTTP ${resp.status})।`, `Email webhook error (HTTP ${resp.status}).`) };
    } catch {
      return { ok: false, error: tSrv(lang, "ইমেইল ওয়েবহুকের সাথে সংযোগ ব্যর্থ হয়েছে।", "Failed to reach email webhook URL.") };
    }
  }

  // 4) Standard Gmail / Custom SMTP (Works locally or on Render Paid plans; Render Free Tier blocks ports 25/465/587)
  let transporter: ReturnType<typeof nodemailer.createTransport> | null = null;
  if (gUser && gPass) {
    transporter = nodemailer.createTransport({
      host: "smtp.gmail.com",
      port: 465,
      secure: true,
      connectionTimeout: 6000,
      greetingTimeout: 6000,
      socketTimeout: 8000,
      auth: { user: gUser, pass: gPass },
    });
  } else if (sHost && sUser && sPass) {
    transporter = nodemailer.createTransport({
      host: sHost,
      port: Number.isFinite(sPort) && sPort > 0 ? sPort : 587,
      secure: sPort === 465,
      connectionTimeout: 6000,
      greetingTimeout: 6000,
      socketTimeout: 8000,
      auth: { user: sUser, pass: sPass },
    });
  }
  if (!transporter) {
    return { ok: false, error: tSrv(lang, "সার্ভারে ইমেইল সেটআপ করা নেই।", "Email service is not configured on the server.") };
  }
  try {
    await transporter.sendMail({
      from: fromAddr ? `"${appTitle.replace(/"/g, "")}" <${fromAddr}>` : undefined,
      to: toEmail,
      subject,
      text: textBody,
      html,
    });
    return { ok: true };
  } catch (err) {
    const eObj = err as { code?: string; responseCode?: number; message?: string };
    const codeStr = String(eObj?.code || "").toUpperCase();
    const msgStr = String(eObj?.message || "");
    console.warn("[email] SMTP sendMail failed:", codeStr || eObj?.responseCode, msgStr.slice(0, 180));
    if (
      codeStr === "ETIMEDOUT" ||
      codeStr === "ESOCKET" ||
      codeStr === "ECONNREFUSED" ||
      codeStr === "ENETUNREACH" ||
      /timeout|timed out|ECONNREFUSED|ETIMEDOUT/i.test(msgStr)
    ) {
      return {
        ok: false,
        error: tSrv(
          lang,
          "Render-এর ফ্রি প্ল্যানে SMTP পোর্ট (465/587) ব্লক থাকে তাই Gmail SMTP কানেক্ট হয়নি। ফ্রি ইমেইল পাঠাতে Google Apps Script (EMAIL_WEBHOOK_URL) অথবা Brevo (BREVO_API_KEY) ব্যবহার করুন।",
          "Render Free Tier blocks outbound SMTP ports (465/587). To send free emails on Render Free Tier, configure EMAIL_WEBHOOK_URL (Google Apps Script) or BREVO_API_KEY over HTTPS."
        ),
      };
    }
    if (codeStr === "EAUTH" || eObj?.responseCode === 535 || /Invalid login|Username and Password not accepted|BadCredentials/i.test(msgStr)) {
      return {
        ok: false,
        error: tSrv(
          lang,
          "Gmail ঠিকানা বা ১৬-অক্ষরের App Password ভুল (সাধারণ Gmail পাসওয়ার্ড কাজ করে না) — আবার যাচাই করুন।",
          "Invalid Gmail address or 16-char App Password (normal Gmail password will not work)."
        ),
      };
    }
    return { ok: false, error: tSrv(lang, "ইমেইল পাঠাতে সমস্যা হয়েছে — Gmail App Password বা SMTP তথ্য যাচাই করুন।", "Failed to send verification email — verify Gmail App Password or SMTP credentials.") };
  }
}

async function dispatchEmailVerificationOtp(toEmail: string, code: string, lang: AppLang, recipientName = ""): Promise<{ ok: boolean; error?: string }> {
  const appTitle = getAppBrandTitle(lang);
  const escHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const safeAppTitle = escHtml(appTitle);
  const cleanRecipient = String(recipientName || "").replace(/[\r\n\t]+/g, " ").trim().slice(0, 80);
  const safeRecipient = cleanRecipient ? escHtml(cleanRecipient) : "";
  const subject = lang === "en"
    ? `${code} is your ${appTitle} Email Verification Code`
    : `${appTitle} — আপনার ইমেইল ভেরিফিকেশন কোড: ${code}`;
  const greetingText = cleanRecipient
    ? (lang === "en" ? `Hi ${cleanRecipient},\n` : `হ্যালো ${cleanRecipient},\n`)
    : "";
  const textBody = `${greetingText}${subject}\nOTP: ${code}`;
  const greetingHtml = safeRecipient
    ? (lang === "en" ? `Hi <strong>${safeRecipient}</strong>,<br>` : `হ্যালো <strong>${safeRecipient}</strong>,<br>`)
    : "";
  const html = `
    <div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;padding:24px;border:1px solid #e2e8f0;border-radius:14px;background:#ffffff">
      <h2 style="margin:0 0 8px;color:#1e293b">${safeAppTitle}</h2>
      <p style="color:#475569;font-size:14px;line-height:1.5">${greetingHtml}${lang === "en" ? "Use this 6-digit verification code to verify your email address (valid for 10 minutes):" : "আপনার ইমেইল (Gmail) ভেরিফাই করতে নিচের ৬ সংখ্যার কোডটি ব্যবহার করুন (মেয়াদ ১০ মিনিট):"}</p>
      <div style="margin:18px 0;padding:14px;text-align:center;font-size:28px;font-weight:800;letter-spacing:6px;color:#3157e8;background:#eff6ff;border-radius:10px;border:1px dashed #93c5fd">${code}</div>
      <p style="color:#94a3b8;font-size:12px;margin:0">${lang === "en" ? "If you did not request this code, ignore this email." : "আপনি এই অনুরোধ না করে থাকলে ইমেইলটি উপেক্ষা করুন।"}</p>
    </div>
  `;
  return sendServerEmail({ toEmail, subject, textBody, html, lang, metaCode: code });
}

async function dispatchPasswordResetOtp(
  toEmail: string,
  code: string,
  lang: AppLang,
  recipientName = "",
  mode: "password" | "username" = "password"
): Promise<{ ok: boolean; error?: string }> {
  const appTitle = getAppBrandTitle(lang);
  const escHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const safeAppTitle = escHtml(appTitle);
  const cleanRecipient = String(recipientName || "").replace(/[\r\n\t]+/g, " ").trim().slice(0, 80);
  const safeRecipient = cleanRecipient ? escHtml(cleanRecipient) : "";
  const isUserMode = mode === "username";
  const subject = lang === "en"
    ? `${code} is your ${appTitle} ${isUserMode ? "Account Recovery" : "Password Reset"} Code`
    : `${appTitle} — আপনার ${isUserMode ? "ইউজারনেম রিকভারি" : "পাসওয়ার্ড রিসেট"} কোড: ${code}`;
  const greetingText = cleanRecipient
    ? (lang === "en" ? `Hi ${cleanRecipient},\n` : `হ্যালো ${cleanRecipient},\n`)
    : "";
  const textBody = `${greetingText}${subject}\nCode: ${code}\n${lang === "en" ? "Valid for 10 minutes. Ignore if you did not request this." : "মেয়াদ ১০ মিনিট। আপনি এই অনুরোধ না করে থাকলে ইমেইলটি উপেক্ষা করুন।"}`;
  const greetingHtml = safeRecipient
    ? (lang === "en" ? `Hi <strong>${safeRecipient}</strong>,<br>` : `হ্যালো <strong>${safeRecipient}</strong>,<br>`)
    : "";
  const leadText = isUserMode
    ? (lang === "en"
        ? "Use this 6-digit security code to recover your username (valid for 10 minutes):"
        : "আপনার ইউজারনেম খুঁজে পেতে নিচের ৬ সংখ্যার সিকিউরিটি কোডটি ব্যবহার করুন (মেয়াদ ১০ মিনিট):")
    : (lang === "en"
        ? "Use this 6-digit security code to reset your password (valid for 10 minutes):"
        : "আপনার পাসওয়ার্ড রিসেট করতে নিচের ৬ সংখ্যার সিকিউরিটি কোডটি ব্যবহার করুন (মেয়াদ ১০ মিনিট):");
  const html = `
    <div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;padding:24px;border:1px solid #e2e8f0;border-radius:14px;background:#ffffff">
      <h2 style="margin:0 0 8px;color:#1e293b">${safeAppTitle}</h2>
      <p style="color:#475569;font-size:14px;line-height:1.5">${greetingHtml}${leadText}</p>
      <div style="margin:18px 0;padding:14px;text-align:center;font-size:28px;font-weight:800;letter-spacing:6px;color:#dc2626;background:#fef2f2;border-radius:10px;border:1px dashed #fca5a5">${code}</div>
      <p style="color:#64748b;font-size:12px;margin:0">${lang === "en" ? "Never share this code with anyone. If you did not request this, you can safely ignore this email." : "কোডটি কারও সাথে শেয়ার করবেন না। আপনি এই অনুরোধ না করে থাকলে ইমেইলটি উপেক্ষা করুন।"}</p>
    </div>
  `;
  return sendServerEmail({ toEmail, subject, textBody, html, lang, metaCode: code });
}

async function dispatchSmsVerificationOtp(toPhone: string, code: string, lang: AppLang): Promise<{ ok: boolean; channel?: "whatsapp" | "sms"; error?: string }> {
  const cfg = getPhoneOtpGatewayConfig();
  if (!cfg) {
    return { ok: false, error: tSrv(lang, "সার্ভারে সরাসরি WhatsApp/SMS গেটওয়ে API সেটআপ করা নেই।", "WhatsApp/SMS gateway API is not configured on the server.") };
  }
  const msg = lang === "en"
    ? `Your Ads Hisab verification code is ${code}. Valid for 10 minutes.`
    : `আপনার Ads Hisab ভেরিফিকেশন কোড: ${code} (মেয়াদ ১০ মিনিট)।`;
  const waPhone = formatWaIntlDigits(toPhone) || toPhone.replace(/\D/g, "");

  if (cfg.kind === "wa_cloud" && cfg.token && cfg.phoneId) {
    try {
      const resp = await fetch(`https://graph.facebook.com/v20.0/${cfg.phoneId}/messages`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${cfg.token}`,
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to: waPhone,
          type: "text",
          text: { body: msg },
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (resp.ok) return { ok: true, channel: "whatsapp" };
      const errBody = await resp.text().catch(() => "");
      console.warn("[whatsapp-otp] Meta Cloud API failed:", resp.status, errBody.slice(0, 200));
      return { ok: false, error: tSrv(lang, `WhatsApp Cloud API ত্রুটি (HTTP ${resp.status})`, `WhatsApp Cloud API error (HTTP ${resp.status})`) };
    } catch {
      return { ok: false, error: tSrv(lang, "WhatsApp Cloud API-তে সংযোগ ব্যর্থ হয়েছে।", "Failed to reach WhatsApp Cloud API.") };
    }
  }

  if (cfg.kind === "wa_webhook" && cfg.url) {
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (cfg.token) {
        headers["Authorization"] = `Bearer ${cfg.token}`;
        headers["x-api-key"] = cfg.token;
      }
      const resp = await fetch(cfg.url.toString(), {
        method: "POST",
        headers,
        body: JSON.stringify({
          to: waPhone,
          phone: waPhone,
          chatId: `${waPhone}@c.us`,
          message: msg,
          body: msg,
          code,
          token: cfg.token || undefined,
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (resp.ok) return { ok: true, channel: "whatsapp" };
      return { ok: false, error: tSrv(lang, `WhatsApp গেটওয়ে ত্রুটি (HTTP ${resp.status})`, `WhatsApp gateway error (HTTP ${resp.status})`) };
    } catch {
      return { ok: false, error: tSrv(lang, "WhatsApp গেটওয়ের সাথে সংযোগ ব্যর্থ হয়েছে।", "Failed to reach WhatsApp gateway.") };
    }
  }

  try {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (cfg.token) {
      headers["x-api-key"] = cfg.token;
      headers["Authorization"] = `Bearer ${cfg.token}`;
    }
    const resp = await fetch(cfg.url!.toString(), {
      method: "POST",
      headers,
      body: JSON.stringify({ to: toPhone, phone: toPhone, number: toPhone, message: msg, code, sender_id: cfg.senderId, api_key: cfg.token || undefined }),
      signal: AbortSignal.timeout(7000),
    });
    if (!resp.ok) {
      return { ok: false, error: tSrv(lang, `SMS গেটওয়ে ত্রুটি (HTTP ${resp.status})`, `SMS gateway error (HTTP ${resp.status})`) };
    }
    return { ok: true, channel: "sms" };
  } catch {
    return { ok: false, error: tSrv(lang, "SMS গেটওয়ের সাথে সংযোগ ব্যর্থ হয়েছে।", "Failed to reach SMS gateway.") };
  }
}

function verifyActiveServerAccount(claims: AuthSessionClaims, lang: AppLang = "bn"):
  | { ok: true; acc: ServerAccount | null }
  | { ok: false; status: number; error: string; forceLogout?: boolean; subscriptionExpired?: boolean; account?: Record<string, unknown> } {
  if (claims.id === "legacy-super-admin") return { ok: true, acc: null };
  const acc = workspaceStore.accounts.find((a) => a.id === claims.id);
  if (!acc) {
    return { ok: false, status: 401, error: tSrv(lang, "সেশন অনুমোদিত নয় — অনুগ্রহ করে পুনরায় লগইন করুন।", "Session unauthorized — please log in again."), forceLogout: true };
  }
  if (acc.status === "suspended") {
    const rTxt = String(acc.statusReason || "").trim();
    return {
      ok: false,
      status: 403,
      error: rTxt
        ? tSrv(lang, `অ্যাকাউন্ট ব্লক (Suspended) করা আছে। কারণ: ${rTxt}`, `Account is suspended. Reason: ${rTxt}`)
        : tSrv(lang, "অ্যাকাউন্ট ব্লক (Suspended) করা আছে।", "Account is suspended."),
      forceLogout: true,
    };
  }
  if (acc.status === "pending") {
    return { ok: false, status: 403, error: tSrv(lang, "আপনার অ্যাকাউন্টটি অ্যাডমিন অনুমোদনের অপেক্ষায় আছে ⏳", "Your account is pending admin approval ⏳"), forceLogout: true };
  }
  if (acc.ownerAccountId) {
    const owner = workspaceStore.accounts.find((a) => a.id === acc.ownerAccountId);
    if (!owner) {
      return { ok: false, status: 401, error: tSrv(lang, "মূল এজেন্সি অ্যাকাউন্ট পাওয়া যায়নি।", "Parent agency account no longer exists."), forceLogout: true };
    }
    if (owner.status === "suspended") {
      const oReason = String(owner.statusReason || "").trim();
      return {
        ok: false,
        status: 403,
        error: oReason
          ? tSrv(lang, `মূল এজেন্সি অ্যাকাউন্ট ব্লক থাকায় এই সাব-অ্যাকাউন্ট বন্ধ রয়েছে। কারণ: ${oReason}`, `Parent agency account is suspended. Reason: ${oReason}`)
          : tSrv(lang, "মূল এজেন্সি অ্যাকাউন্ট ব্লক থাকায় এই সাব-অ্যাকাউন্ট বন্ধ রয়েছে।", "Parent agency account is suspended."),
        forceLogout: true,
      };
    }
    if (owner.status === "pending") {
      return { ok: false, status: 403, error: tSrv(lang, "মূল এজেন্সি অ্যাকাউন্ট অনুমোদনের অপেক্ষায় আছে।", "Parent agency account is pending approval."), forceLogout: true };
    }
    if (isServerAccountExpired(owner)) {
      return {
        ok: false,
        status: 403,
        error: tSrv(lang, `এজেন্সি মালিকের সাবস্ক্রিপশন মেয়াদ (${owner.expiryDate}) শেষ হওয়ায় আপনার সাব-অ্যাকাউন্ট অটো-লক হয়েছে 🔒`, `Agency subscription expired on (${owner.expiryDate}) — sub-account locked 🔒`),
        forceLogout: true,
        subscriptionExpired: true,
        account: sanitizeAccountForClient(acc),
      };
    }
  } else if (isServerAccountExpired(acc)) {
    return {
      ok: false,
      status: 403,
      error: tSrv(lang, `ফ্রি ট্রায়াল / সাবস্ক্রিপশন মেয়াদ (${acc.expiryDate}) শেষ হওয়ায় অ্যাকাউন্ট অটো-লক হয়েছে 🔒`, `Free trial / subscription expired on (${acc.expiryDate}) — account auto-locked 🔒`),
      forceLogout: true,
      subscriptionExpired: true,
      account: sanitizeAccountForClient(acc),
    };
  }
  return { ok: true, acc };
}

function workspaceKeyForClaims(claims: AuthSessionClaims): string {
  if (claims.id === "legacy-super-admin" || claims.role === "super_admin") {
    return "master";
  }
  const acc = workspaceStore.accounts.find((a) => a.id === claims.id);
  if (acc?.ownerAccountId) {
    return `acc_${acc.ownerAccountId}`;
  }
  if (!acc?.ownerAccountId && (claims.role === "staff" || claims.role === "admin")) {
    return "master";
  }
  return `acc_${claims.id}`;
}

function isSafeExternalHttpsUrl(rawUrl: string): URL | null {
  try {
    const u = new URL(String(rawUrl || "").trim());
    if (u.protocol !== "https:") return null;
    const h = u.hostname.toLowerCase();
    if (!h || h === "localhost" || h.endsWith(".local") || h.endsWith(".internal")) return null;
    if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[01])\.|::1$|fc|fd|fe80)/i.test(h)) return null;
    return u;
  } catch {
    return null;
  }
}

type AppLang = "bn" | "en";

function normalizeAppLang(raw: unknown): AppLang {
  return String(raw || "").trim().toLowerCase() === "en" ? "en" : "bn";
}

function reqLang(req: express.Request): AppLang {
  const hdr = req.headers["x-app-lang"] || req.query?.lang || (req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>).lang : "");
  return normalizeAppLang(hdr);
}

function tSrv(lang: AppLang, bn: string, en: string): string {
  return lang === "en" ? en : bn;
}

function fmtSrvTime(lang: AppLang = "en", ts = Date.now()): string {
  try {
    return new Date(ts).toLocaleString(lang === "en" ? "en-US" : "bn-BD");
  } catch {
    return new Date(ts).toISOString();
  }
}

let cachedAiKey = "";
let cachedAiClient: GoogleGenAI | null = null;
let cachedAiBetaClient: GoogleGenAI | null = null;

function getRawGeminiApiKey(): string {
  const clean = (v: unknown) => String(v || "").trim().replace(/^["']+|["']+$/g, "").trim();
  // 1. Direct standard keys
  const direct = clean(
    process.env.GEMINI_API_KEY
    || process.env.GOOGLE_API_KEY
    || process.env.GEMINI_KEY
    || process.env.gemini_api_key
    || process.env.GOOGLE_GEMINI_API_KEY
    || process.env.GEMINI_APIKEY
  );
  if (direct && !direct.startsWith("__AISTUDIO_") && !direct.includes("PLACEHOLDER")) {
    return direct;
  }
  // 2. Scan any env key containing 'gemini' or 'gimini' (handles 'gimini key', 'gemini_key', etc.)
  for (const [k, v] of Object.entries(process.env)) {
    const lk = k.toLowerCase().replace(/[\s_-]+/g, "");
    if (lk.includes("gemini") || lk.includes("gimini")) {
      const val = clean(v);
      if (val && !val.startsWith("__AISTUDIO_") && !val.includes("PLACEHOLDER")) {
        return val;
      }
    }
  }
  // 3. Scan for Google API key value patterns (starts with AIzaSy or AQ.)
  for (const [, v] of Object.entries(process.env)) {
    const val = clean(v);
    if ((val.startsWith("AIzaSy") && val.length >= 35) || (val.startsWith("AQ.") && val.length >= 35)) {
      if (!val.startsWith("__AISTUDIO_") && !val.includes("PLACEHOLDER")) {
        return val;
      }
    }
  }
  // 4. Try reading from .env file
  try {
    const envPath = path.join(__dirname, ".env");
    if (fs.existsSync(envPath)) {
      const content = fs.readFileSync(envPath, "utf8");
      const lines = content.split("\n");
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const eqIdx = trimmed.indexOf("=");
        if (eqIdx <= 0) continue;
        const keyName = trimmed.slice(0, eqIdx).trim().toLowerCase().replace(/[\s_-]+/g, "");
        const rawVal = clean(trimmed.slice(eqIdx + 1));
        if ((keyName.includes("gemini") || keyName.includes("gimini") || rawVal.startsWith("AQ.") || rawVal.startsWith("AIzaSy")) && rawVal && !rawVal.startsWith("__AISTUDIO_") && !rawVal.includes("PLACEHOLDER")) {
          return rawVal;
        }
      }
    }
  } catch {
    // ignore .env read error
  }
  return "";
}

function ensureAiClients() {
  const apiKey = getRawGeminiApiKey();
  if (!apiKey) {
    cachedAiKey = "";
    cachedAiClient = null;
    cachedAiBetaClient = null;
    return;
  }
  if (cachedAiKey !== apiKey || !cachedAiClient || !cachedAiBetaClient) {
    cachedAiKey = apiKey;
    cachedAiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });
    // Live API & TTS (speechMetadata / speechConfig) require v1beta on @google/genai >= 3.0.0
    cachedAiBetaClient = new GoogleGenAI({
      apiKey,
      apiVersion: "v1beta",
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });
  }
}

function getAiClient(): GoogleGenAI | null {
  ensureAiClients();
  return cachedAiClient;
}

function getAiBetaClient(): GoogleGenAI | null {
  ensureAiClients();
  return cachedAiBetaClient;
}

async function startServer() {
  await hydrateStoresFromFirebaseCloud();
  syncBuildHashUpdateStatus(true);

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);

  // Iframe-safe security headers (never sets X-Frame-Options or blocks same-origin popups)
  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(self), geolocation=(), payment=()");
    res.setHeader("X-DNS-Prefetch-Control", "off");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin-allow-popups");
    const isHttps = req.secure || String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim() === "https";
    if (process.env.NODE_ENV === "production" && isHttps) {
      res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }
    next();
  });

  // Lightweight bounded in-memory sliding-window rate limiter for API routes
  const rateBuckets = new Map<string, { count: number; resetAt: number }>();
  const RATE_WINDOW_MS = 60_000;
  const RATE_MAX_BUCKETS = 10_000;
  const rateCleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of rateBuckets) {
      if (v.resetAt <= now) rateBuckets.delete(k);
    }
  }, 60_000);
  if (typeof rateCleanupTimer.unref === "function") rateCleanupTimer.unref();

  app.use("/api", (req, res, next) => {
    const p = req.path || "";
    if (p === "/health" || p === "/app-version" || p === "/live-voice" || p === "/team-room") {
      next();
      return;
    }
    const clientIp = String(req.ip || req.socket?.remoteAddress || "unknown").slice(0, 80);
    const isAuthWrite = req.method === "POST" && p.startsWith("/auth/");
    const limit = isAuthWrite ? 40 : 240;
    const key = `${isAuthWrite ? "auth" : "api"}:${clientIp}`;
    const now = Date.now();
    let bucket = rateBuckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      if (rateBuckets.size >= RATE_MAX_BUCKETS) {
        const oldestKey = rateBuckets.keys().next().value;
        if (oldestKey) rateBuckets.delete(oldestKey);
      }
      bucket = { count: 0, resetAt: now + RATE_WINDOW_MS };
      rateBuckets.set(key, bucket);
    }
    bucket.count += 1;
    if (bucket.count > limit) {
      const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      res.setHeader("Retry-After", String(retryAfter));
      res.status(429).json({
        error: tSrv(reqLang(req), "অনেক বেশি অনুরোধ পাঠানো হয়েছে। কিছুক্ষণ পরে আবার চেষ্টা করুন।", "Too many requests. Please try again shortly."),
      });
      return;
    }
    next();
  });

  app.use(express.json({ limit: "8mb" }));

  // Helper to resolve canonical public origin for SEO files & legal pages
  const resolvePublicOrigin = (req: express.Request): string => {
    const configured = String(process.env.APP_URL || "").trim().replace(/\/+$/, "");
    if (/^https?:\/\//i.test(configured) && !configured.includes("MY_APP_URL")) return configured;
    const protoRaw = String(req.headers["x-forwarded-proto"] || req.protocol || "https").split(",")[0].trim();
    const proto = protoRaw === "http" ? "http" : "https";
    const hostRaw = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim();
    const safeHost = /^[a-zA-Z0-9._:\-]+$/.test(hostRaw) ? hostRaw : "adsmanagerbd.onrender.com";
    return `${proto}://${safeHost}`;
  };

  const escHtml = (value: unknown): string =>
    String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");

  const getPublicLegalText = (kind: "terms" | "privacy", lang: "bn" | "en", brandName: string): string => {
    const meta = workspaceStore.superAdminMeta && typeof workspaceStore.superAdminMeta === "object"
      ? (workspaceStore.superAdminMeta as Record<string, unknown>)
      : {};
    const custom = String(kind === "privacy" ? meta.customPrivacyText || "" : meta.customTermsText || "").trim();
    if (custom) return custom;
    if (kind === "privacy") {
      return lang === "en"
        ? [
            `${brandName} — Privacy Policy`,
            `Last Updated: 2026`,
            ``,
            `1. Information We Collect`,
            `We collect only the account details you provide (name, username, email, phone) and the business records (clients, campaigns, payments, notes) you choose to save.`,
            ``,
            `2. How We Use Information`,
            `Your data is used solely to operate your dashboard, generate invoices and reports, power client portals, send requested notifications, and provide support.`,
            ``,
            `3. Card & Payment Data Safety`,
            `For security, only the last 4 masked digits of a card may be recorded. We never request or store CVV/CVC codes or card PINs.`,
            ``,
            `4. Third-Party Integrations`,
            `When you connect Meta or Google integrations, data is fetched strictly to display your campaign spend and metrics. WhatsApp report buttons open directly inside your own WhatsApp app.`,
            ``,
            `5. Browser Cache & Storage`,
            `Temporary app files may be cached for speed. Clearing cache only refreshes old app files and never deletes your customers, ads, or financial records.`,
            ``,
            `6. No Selling of Data`,
            `We never sell, rent, or trade your personal or client business information to third parties.`,
            ``,
            `7. Your Rights`,
            `You may review, edit, export/backup your records, or request account deletion at any time.`,
            ``,
            `8. Policy Updates & Contact`,
            `This policy may be updated as features evolve. Contact us via Settings → Support inside the app for any privacy questions.`,
          ].join("\n")
        : [
            `${brandName} — গোপনীয়তা নীতি (Privacy Policy)`,
            `সর্বশেষ আপডেট: ২০২৬`,
            ``,
            `১. আমরা কী কী তথ্য সংগ্রহ করি`,
            `অ্যাকাউন্ট তৈরি ও সফটওয়্যার ব্যবহারের জন্য আপনার নাম, ইউজারনেম, ইমেইল, মোবাইল নম্বর এবং আপনি নিজে যেসব ক্লায়েন্ট, ক্যাম্পেইন, পেমেন্ট ও হিসাবের তথ্য সংরক্ষণ করেন—শুধু সেগুলোই রাখা হয়।`,
            ``,
            `২. তথ্য কীভাবে ব্যবহার করা হয়`,
            `আপনার ড্যাশবোর্ড, ইনভয়েস, ক্লায়েন্ট পোর্টাল, WhatsApp রিপোর্ট, আপডেট নোটিশ এবং সাপোর্ট সেবা সঠিকভাবে চালানোর জন্য এসব তথ্য ব্যবহৃত হয়।`,
            ``,
            `৩. কার্ড ও পেমেন্ট তথ্যের নিরাপত্তা`,
            `নিরাপত্তার স্বার্থে ব্যাংক কার্ডের পুরো নম্বর নয়—শুধু শেষ ৪ ডিজিট (মাস্কড) রাখা হয়। আমরা কখনোই আপনার কার্ডের CVV/CVC বা PIN চাই না বা সংরক্ষণ করি না।`,
            ``,
            `৪. তৃতীয় পক্ষের সংযোগ (API ও WhatsApp)`,
            `আপনি নিজে Meta বা Google API কানেক্ট করলে শুধু আপনার অনুমোদিত ক্যাম্পেইন খরচ ও রিপোর্ট দেখানোর জন্যই সেটি ব্যবহৃত হয়। WhatsApp রিপোর্ট পাঠানোর সময় মেসেজটি সরাসরি আপনার নিজের WhatsApp অ্যাপে ওপেন হয়।`,
            ``,
            `৫. ক্যাশ, ব্রাউজার ও ক্লাউড ব্যাকআপ`,
            `দ্রুত লোড হওয়ার জন্য ব্রাউজারে কিছু অস্থায়ী ফাইল (Cache) থাকে। “ক্যাশ পরিষ্কার” করলে শুধু ওই পুরোনো অ্যাপ ফাইল মুছে নতুন ভার্সন আসে—আপনার কাস্টমার, অ্যাড বা হিসাবের কোনো ডেটা মুছে যায় না।`,
            ``,
            `৬. ডেটা বিক্রি না করার অঙ্গীকার`,
            `আমরা কখনোই আপনার বা আপনার ক্লায়েন্টদের ব্যক্তিগত বা ব্যবসার তথ্য কোনো তৃতীয় পক্ষের কাছে বিক্রি বা ভাড়া দিই না।`,
            ``,
            `৭. আপনার অধিকার`,
            `আপনি যেকোনো সময় আপনার তথ্য দেখতে, সম্পাদনা করতে, ব্যাকআপ/এক্সপোর্ট করতে অথবা অ্যাকাউন্ট মুছে ফেলার অনুরোধ করতে পারবেন।`,
            ``,
            `৮. নীতিমালা পরিবর্তন ও যোগাযোগ`,
            `প্রয়োজন অনুযায়ী এই গোপনীয়তা নীতি হালনাগাদ হতে পারে। কোনো প্রশ্ন থাকলে অ্যাপের ভেতরে “সেটিংস → সাপোর্ট ও সহায়তা” থেকে যোগাযোগ করুন।`,
          ].join("\n");
    }
    return lang === "en"
      ? [
          `${brandName} — Terms & Conditions`,
          `Last Updated: 2026`,
          ``,
          `1. Acceptance of Terms`,
          `By creating an account or using this software, you agree to these Terms & Conditions. If you do not agree, please discontinue use.`,
          ``,
          `2. Account & Password Security`,
          `You are responsible for keeping your login credentials and staff permissions secure. All actions performed under your account remain your responsibility.`,
          ``,
          `3. Data Accuracy & Billing Calculations`,
          `The software calculates reports, bills, and balances based on the rates, spend, and payments you enter or sync. Users are responsible for reviewing final figures and invoices.`,
          ``,
          `4. Subscriptions, Payments & Refunds`,
          `Paid plans are billed at the displayed rate and duration. Activated subscriptions are generally non-refundable, though technical billing issues will be resolved via support.`,
          ``,
          `5. Prohibited Use`,
          `Fraud, unauthorized access, abuse, scraping, spamming, or any illegal activity is strictly prohibited.`,
          ``,
          `6. Updates & Maintenance`,
          `We may release updates, improvements, or maintenance notices at any time. Critical security or breaking changes may require a mandatory update before continued use.`,
          ``,
          `7. Limitation of Liability`,
          `We are not liable for losses caused by internet outages, user input errors, device loss, or third-party service disruptions (including Meta, Google, YouTube, TikTok, or WhatsApp).`,
          ``,
          `8. Suspension & Termination`,
          `Accounts violating these terms or posing security risks may be suspended or terminated.`,
          ``,
          `9. Support & Contact`,
          `For questions or help, please reach out via Settings → Support inside the app.`,
        ].join("\n")
      : [
          `${brandName} — ব্যবহারের শর্তাবলি (Terms & Conditions)`,
          `সর্বশেষ আপডেট: ২০২৬`,
          ``,
          `১. শর্তাবলি গ্রহণ`,
          `এই সফটওয়্যার ব্যবহার বা অ্যাকাউন্ট তৈরি করার মাধ্যমে আপনি নিচের সব শর্তাবলি মেনে নিচ্ছেন। শর্তে সম্মত না হলে অনুগ্রহ করে সফটওয়্যারটি ব্যবহার করবেন না।`,
          ``,
          `২. অ্যাকাউন্ট ও পাসওয়ার্ড নিরাপত্তা`,
          `আপনার অ্যাকাউন্টের ইউজারনেম, পাসওয়ার্ড ও স্টাফ অ্যাক্সেস নিরাপদ রাখার দায়িত্ব আপনার নিজের। আপনার অ্যাকাউন্ট থেকে করা যেকোনো এন্ট্রি বা পরিবর্তনের জন্য আপনি দায়ী থাকবেন।`,
          ``,
          `৩. হিসাব-নিকাশ ও তথ্যের সঠিকতা`,
          `এই সফটওয়্যার আপনার দেওয়া ডলার রেট, খরচ, পেমেন্ট ও ক্যাম্পেইন তথ্যের ভিত্তিতে হিসাব তৈরি করে। কোনো ভুল এন্ট্রি বা তৃতীয় পক্ষের (Meta/Google/YouTube/TikTok) চার্জ পরিবর্তনের ফলে হিসাবের পার্থক্য হলে তা যাচাই করার দায়িত্ব ব্যবহারকারীর।`,
          ``,
          `৪. সাবস্ক্রিপশন, পেমেন্ট ও রিফান্ড`,
          `পেইড প্ল্যান বা সেবা গ্রহণের আগে প্রদর্শিত মূল্য ও মেয়াদ দেখে নিশ্চিত হয়ে নিন। একবার অ্যাক্টিভ হওয়া সাবস্ক্রিপশন সাধারণত অফেরতযোগ্য (Non-refundable), তবে প্রযুক্তিগত সমস্যা হলে সাপোর্টে যোগাযোগ করলে সমাধান দেওয়া হবে।`,
          ``,
          `৫. নিষিদ্ধ ব্যবহার`,
          `অবৈধ বিজ্ঞাপন, প্রতারণা, অন্যের অ্যাকাউন্টে অননুমোদিত প্রবেশ, স্প্যামিং, অথবা সফটওয়্যারের ক্ষতি করার মতো কোনো কার্যক্রম সম্পূর্ণ নিষিদ্ধ।`,
          ``,
          `৬. আপডেট ও পরিবর্তন`,
          `সফটওয়্যারের মান, ফিচার ও নিরাপত্তা বাড়াতে যেকোনো সময় আপডেট দেওয়া হতে পারে। গুরুত্বপূর্ণ নিরাপত্তা আপডেটের ক্ষেত্রে সবার জন্য বাধ্যতামূলক আপডেট চালু করা হতে পারে।`,
          ``,
          `৭. দায়বদ্ধতার সীমা`,
          `ইন্টারনেট বিভ্রাট, ব্রাউজার সমস্যা, ডিভাইস হারানো অথবা Meta/Google/WhatsApp-এর মতো বাইরের প্ল্যাটফর্মের সার্ভার বন্ধ থাকা বা নীতিমালার পরিবর্তনের কারণে সৃষ্ট ক্ষতির জন্য সফটওয়্যার কর্তৃপক্ষ দায়ী থাকবে না।`,
          ``,
          `৮. অ্যাকাউন্ট স্থগিত বা বাতিল`,
          `শর্ত ভঙ্গ বা নিরাপত্তার ঝুঁকি দেখা গেলে কর্তৃপক্ষ যেকোনো অ্যাকাউন্ট সাময়িকভাবে স্থগিত বা স্থায়ীভাবে বন্ধ করার অধিকার রাখে।`,
          ``,
          `৯. যোগাযোগ ও সহায়তা`,
          `যেকোনো প্রশ্ন বা অভিযোগ থাকলে অ্যাপের ভেতরে “সেটিংস → সাপোর্ট ও সহায়তা” থেকে আমাদের সাথে যোগাযোগ করুন।`,
        ].join("\n");
  };

  const renderLegalPage = (req: express.Request, res: express.Response, kind: "terms" | "privacy") => {
    const lang: "bn" | "en" = String(req.query?.lang || "").toLowerCase() === "en" ? "en" : "bn";
    const brandName = String(process.env.APP_BRAND_NAME || "").trim() || "Ads হিসাব ম্যানেজার Pro";
    const title = kind === "privacy"
      ? (lang === "en" ? `Privacy Policy — ${brandName}` : `গোপনীয়তা নীতি (Privacy Policy) — ${brandName}`)
      : (lang === "en" ? `Terms & Conditions — ${brandName}` : `ব্যবহারের শর্তাবলি (Terms & Conditions) — ${brandName}`);
    const bodyText = getPublicLegalText(kind, lang, brandName);
    const origin = resolvePublicOrigin(req);
    const canonical = `${origin}/${kind}`;
    const otherKind = kind === "privacy" ? "terms" : "privacy";
    const otherLabel = otherKind === "privacy"
      ? (lang === "en" ? "Privacy Policy" : "গোপনীয়তা নীতি")
      : (lang === "en" ? "Terms & Conditions" : "ব্যবহারের শর্তাবলি");
    const backLabel = lang === "en" ? "← Back to App" : "← অ্যাপে ফিরে যান";
    const html = `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escHtml(title)}</title>
<meta name="description" content="${escHtml(title)}">
<link rel="canonical" href="${escHtml(canonical)}">
<style>
  :root{color-scheme:light dark}
  *{box-sizing:border-box}
  body{margin:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','Hind Siliguri','Noto Sans Bengali',Roboto,sans-serif;background:#f4f6fb;color:#0f172a;line-height:1.7;padding:24px 16px}
  .wrap{max-width:780px;margin:0 auto;background:#fff;border:1px solid #e2e8f0;border-radius:18px;padding:28px 26px;box-shadow:0 12px 32px rgba(15,23,42,.06)}
  .top{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;border-bottom:1px solid #e2e8f0;padding-bottom:14px;margin-bottom:20px}
  .brand{font-weight:800;font-size:15px;color:#3157e8;text-decoration:none}
  .nav{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
  .btn{display:inline-flex;align-items:center;gap:6px;padding:7px 12px;border-radius:10px;border:1px solid #cbd5e1;background:#f8fafc;color:#0f172a;text-decoration:none;font-size:12.5px;font-weight:600}
  .btn:hover{background:#eef2ff;border-color:#93c5fd;color:#1d4ed8}
  .btn.active{background:#3157e8;border-color:#3157e8;color:#fff}
  h1{margin:0 0 14px;font-size:22px;line-height:1.35;color:#0f172a}
  .doc{white-space:pre-wrap;font-size:14.5px;color:#1e293b;margin:0}
  .foot{margin-top:24px;padding-top:14px;border-top:1px solid #e2e8f0;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;font-size:12.5px;color:#64748b}
  @media (prefers-color-scheme:dark){
    body{background:#0b1120;color:#e2e8f0}
    .wrap{background:#111827;border-color:#1f2937;box-shadow:0 16px 40px rgba(0,0,0,.35)}
    .top,.foot{border-color:#1f2937}
    h1{color:#f8fafc}
    .doc{color:#cbd5e1}
    .btn{background:#1f2937;border-color:#334155;color:#e2e8f0}
    .btn:hover{background:#1e3a8a;border-color:#60a5fa;color:#fff}
    .brand{color:#93c5fd}
  }
</style>
</head>
<body>
  <main class="wrap">
    <header class="top">
      <a class="brand" href="/">${escHtml(brandName)}</a>
      <nav class="nav" aria-label="Legal navigation">
        <a class="btn ${lang === "bn" ? "active" : ""}" href="/${kind}?lang=bn">বাংলা</a>
        <a class="btn ${lang === "en" ? "active" : ""}" href="/${kind}?lang=en">English</a>
        <a class="btn" href="/${otherKind}?lang=${lang}">${escHtml(otherLabel)}</a>
      </nav>
    </header>
    <h1>${escHtml(title)}</h1>
    <div class="doc">${escHtml(bodyText)}</div>
    <footer class="foot">
      <a class="btn" href="/">${escHtml(backLabel)}</a>
      <span>© 2026 ${escHtml(brandName)}</span>
    </footer>
  </main>
</body>
</html>`;
    res.setHeader("Cache-Control", "public, max-age=300");
    res.type("html").send(html);
  };

  app.get("/privacy", (req, res) => renderLegalPage(req, res, "privacy"));
  app.get("/privacy-policy", (req, res) => res.redirect(301, req.query?.lang === "en" ? "/privacy?lang=en" : "/privacy"));
  app.get("/terms", (req, res) => renderLegalPage(req, res, "terms"));
  app.get("/terms-and-conditions", (req, res) => res.redirect(301, req.query?.lang === "en" ? "/terms?lang=en" : "/terms"));

  app.get("/robots.txt", (req, res) => {
    const origin = resolvePublicOrigin(req);
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.type("text/plain").send(`User-agent: *\nAllow: /\nAllow: /privacy\nAllow: /terms\nDisallow: /api/\n\nSitemap: ${origin}/sitemap.xml\n`);
  });

  app.get("/sitemap.xml", (req, res) => {
    const origin = resolvePublicOrigin(req);
    const today = new Date().toISOString().slice(0, 10);
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>${escHtml(origin)}/</loc>
    <lastmod>${today}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>1.0</priority>
  </url>
  <url>
    <loc>${escHtml(origin)}/privacy</loc>
    <lastmod>${today}</lastmod>
    <changefreq>monthly</changefreq>
    <priority>0.5</priority>
  </url>
  <url>
    <loc>${escHtml(origin)}/terms</loc>
    <lastmod>${today}</lastmod>
    <changefreq>monthly</changefreq>
    <priority>0.5</priority>
  </url>
</urlset>
`;
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.type("application/xml").send(xml);
  });

  let broadcastCommunity = () => {};
  let broadcastTeamEvent = (_payload: Record<string, unknown>) => {};
  let broadcastTeamEventToSuperAdmins = (_payload: Record<string, unknown>) => {};

  app.get("/api/health", (_req, res) => {
    res.json({
      ok: true,
      aiConfigured: Boolean(getRawGeminiApiKey()),
      workspaceReady: true,
      adminClaimed: Boolean(workspaceStore.adminPassHash || process.env.ADMIN_PASSCODE),
      envAdminSet: Boolean(process.env.ADMIN_PASSCODE),
      metaConfigured: Boolean(process.env.META_ACCESS_TOKEN),
      webhookSecretConfigured: Boolean(process.env.PAYMENT_WEBHOOK_SECRET),
      cloudPersistenceEnabled: Boolean(getValidatedFirebaseStoreEndpoint()),
      cloudEncrypted: Boolean(getCloudBackupPassphrase()),
      cloudLastSyncAt: cloudSyncState.lastSyncAt || 0,
      cloudLastError: cloudSyncState.lastError || "",
      emailVerifyConfigured: isEmailVerificationConfigured(),
      smsVerifyConfigured: isSmsVerificationConfigured(),
      version: cachedPkgVersion,
      buildHash: getAppBuildHash(),
      serverBootId: SERVER_BOOT_ID,
    });
  });

  app.get("/api/app-version", (_req, res) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.json({
      ok: true,
      version: cachedPkgVersion,
      buildHash: getAppBuildHash(),
      serverBootId: SERVER_BOOT_ID,
      updateStatus: workspaceStore.liveUpdateStatus,
    });
  });

  app.get("/api/push/public-key", (_req, res) => {
    const v = ensureVapidKeys();
    res.json({ ok: true, publicKey: v.publicKey });
  });

  app.post("/api/push/subscribe", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "অনুমতি নেই। আগে লগইন করুন।", "Unauthorized. Please log in first.") });
      return;
    }
    const activeCheck = verifyActiveServerAccount(claims, lang);
    if (!activeCheck.ok) {
      res.status(activeCheck.status).json(activeCheck);
      return;
    }
    const validSub = validatePushSubscriptionInput(req.body?.subscription);
    if (!validSub) {
      res.status(400).json({ error: tSrv(lang, "সঠিক Web Push সাবস্ক্রিপশন তথ্য পাওয়া যায়নি।", "Invalid Web Push subscription payload.") });
      return;
    }
    const rawPrefs = req.body?.prefs && typeof req.body.prefs === "object" ? (req.body.prefs as Record<string, unknown>) : {};
    const prefs = {
      payment: rawPrefs.payment !== false,
      lowCard: rawPrefs.lowCard !== false,
      login: rawPrefs.login !== false,
    };
    const wKey = workspaceKeyForClaims(claims);
    const now = Date.now();
    if (!Array.isArray(workspaceStore.pushSubscriptions)) workspaceStore.pushSubscriptions = [];
    const existing = workspaceStore.pushSubscriptions.find((s) => s.endpoint === validSub.endpoint);
    if (existing) {
      existing.keys = validSub.keys;
      existing.userId = claims.id;
      existing.username = String(claims.username || "").trim().toLowerCase();
      existing.role = claims.role;
      existing.workspaceKey = wKey;
      existing.prefs = prefs;
      existing.userAgent = String(req.headers["user-agent"] || "").slice(0, 180);
      existing.updatedAt = now;
    } else {
      workspaceStore.pushSubscriptions.unshift({
        id: `push_${now.toString(36)}_${crypto.randomBytes(3).toString("hex")}`,
        endpoint: validSub.endpoint,
        keys: validSub.keys,
        userId: claims.id,
        username: String(claims.username || "").trim().toLowerCase(),
        role: claims.role,
        workspaceKey: wKey,
        prefs,
        userAgent: String(req.headers["user-agent"] || "").slice(0, 180),
        createdAt: now,
        updatedAt: now,
      });
      workspaceStore.pushSubscriptions = workspaceStore.pushSubscriptions.slice(0, 500);
    }
    persistWorkspaceStore();
    res.json({ ok: true, count: workspaceStore.pushSubscriptions.filter((s) => s.userId === claims.id).length });
  });

  app.post("/api/push/unsubscribe", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "অনুমতি নেই।", "Unauthorized.") });
      return;
    }
    const endpoint = typeof req.body?.endpoint === "string" ? req.body.endpoint.trim() : "";
    if (!Array.isArray(workspaceStore.pushSubscriptions)) workspaceStore.pushSubscriptions = [];
    const before = workspaceStore.pushSubscriptions.length;
    workspaceStore.pushSubscriptions = workspaceStore.pushSubscriptions.filter((s) => {
      if (s.userId !== claims.id) return true;
      return endpoint ? s.endpoint !== endpoint : false;
    });
    if (workspaceStore.pushSubscriptions.length !== before) persistWorkspaceStore();
    res.json({ ok: true });
  });

  app.post("/api/push/native-register", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "অনুমতি নেই। আগে লগইন করুন।", "Unauthorized. Please log in first.") });
      return;
    }
    const activeCheck = verifyActiveServerAccount(claims, lang);
    if (!activeCheck.ok) {
      res.status(activeCheck.status).json(activeCheck);
      return;
    }
    const rawPrefs = req.body?.prefs && typeof req.body.prefs === "object" ? (req.body.prefs as Record<string, unknown>) : {};
    const prefs = {
      payment: rawPrefs.payment !== false,
      lowCard: rawPrefs.lowCard !== false,
      login: rawPrefs.login !== false,
    };
    const wKey = workspaceKeyForClaims(claims);
    const now = Date.now();
    if (!Array.isArray(workspaceStore.nativePushDevices)) workspaceStore.nativePushDevices = [];
    const existing = workspaceStore.nativePushDevices.find((d) => d.userId === claims.id && d.workspaceKey === wKey);
    if (existing) {
      existing.username = String(claims.username || "").trim().toLowerCase();
      existing.role = claims.role;
      existing.prefs = prefs;
      existing.updatedAt = now;
    } else {
      workspaceStore.nativePushDevices.unshift({
        userId: claims.id,
        username: String(claims.username || "").trim().toLowerCase(),
        role: claims.role,
        workspaceKey: wKey,
        prefs,
        updatedAt: now,
      });
      workspaceStore.nativePushDevices = workspaceStore.nativePushDevices.slice(0, 300);
    }
    persistWorkspaceStore();
    res.json({ ok: true, serverTime: now });
  });

  app.get("/api/push/pending", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "অনুমতি নেই।", "Unauthorized.") });
      return;
    }
    const activeCheck = verifyActiveServerAccount(claims, lang);
    if (!activeCheck.ok) {
      res.status(activeCheck.status).json(activeCheck);
      return;
    }
    const wKey = workspaceKeyForClaims(claims);
    const rawSince = Number(req.query?.since || 0);
    const now = Date.now();
    const since = Number.isFinite(rawSince) && rawSince > 0 ? rawSince : now - 3600000;
    const device = (workspaceStore.nativePushDevices || []).find((d) => d.userId === claims.id && d.workspaceKey === wKey);
    const list = (workspaceStore.nativePushAlerts || [])
      .filter((a) => a && Number(a.ts) > since && matchesNativeAlertForClaims(a, claims, wKey, device?.prefs))
      .slice(0, 15)
      .reverse()
      .map((a) => ({ id: a.id, ts: a.ts, title: a.title, body: a.body, tag: a.tag || "ads-hisab-alert" }));
    res.json({ ok: true, alerts: list, serverTime: now });
  });

  app.post("/api/push/test", async (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "অনুমতি নেই।", "Unauthorized.") });
      return;
    }
    const activeCheck = verifyActiveServerAccount(claims, lang);
    if (!activeCheck.ok) {
      res.status(activeCheck.status).json(activeCheck);
      return;
    }
    const isNative = Boolean(req.body?.nativeAndroid);
    const mySubs = (workspaceStore.pushSubscriptions || []).filter((s) => s.userId === claims.id);
    if (!mySubs.length && !isNative) {
      res.status(404).json({ error: tSrv(lang, "এই ডিভাইসটি এখনো ব্যাকগ্রাউন্ড পুশ নোটিফিকেশনে যুক্ত হয়নি।", "This device is not subscribed to background push yet.") });
      return;
    }
    const r = await sendPushToTargets(
      { userIds: [claims.id] },
      {
        title: "Ads হিসাব ম্যানেজার Pro",
        body: tSrv(lang, "🧪 ব্যাকগ্রাউন্ড পুশ চালু আছে! অ্যাপ বন্ধ থাকলেও নোটিফিকেশন আসবে।", "🧪 Background push is active! Alerts arrive even when the app is closed."),
        tag: `push-test-${claims.id}`,
      }
    );
    res.json({ ok: r.sent > 0 || isNative, nativeQueued: isNative, sent: r.sent, failed: r.failed, count: mySubs.length });
  });

  app.post("/api/system/update-status", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: tSrv(lang, "শুধু সুপার অ্যাডমিন সিস্টেম আপডেট স্ট্যাটাস নিয়ন্ত্রণ করতে পারবেন।", "Only Super Admin can control system update status.") });
      return;
    }
    const action = String(req.body?.action || "").trim();
    const customMsg = typeof req.body?.message === "string" ? req.body.message.trim().slice(0, 240) : "";
    const changelog = typeof req.body?.changelog === "string" ? req.body.changelog.trim().slice(0, 600) : "";
    const reqMode = req.body?.updateMode === "force" ? "force" : "optional";
    const curEpoch = Math.max(1, Number(workspaceStore.liveUpdateStatus?.reloadEpoch) || 1);
    const buildHash = getAppBuildHash(true);

    if (action === "start_updating") {
      workspaceStore.liveUpdateStatus = {
        stage: "updating",
        message: customMsg || tSrv(lang, "সিস্টেমে নতুন আপডেট চলছে — কিছুক্ষণের মধ্যেই নতুন ফিচার যুক্ত হবে।", "System update in progress — new features will be live shortly."),
        versionLabel: cachedPkgVersion,
        reloadEpoch: curEpoch,
        screenLock: Boolean(req.body?.screenLock),
        updateMode: reqMode,
        changelog: changelog || String(workspaceStore.liveUpdateStatus?.changelog || ""),
        targetBuildHash: String(workspaceStore.liveUpdateStatus?.targetBuildHash || ""),
        updatedAt: Date.now(),
        updatedBy: claims.username,
      };
    } else if (action === "start_screen_lock") {
      workspaceStore.liveUpdateStatus = {
        stage: "updating",
        message: customMsg || tSrv(lang, "সিস্টেমে গুরুত্বপূর্ণ আপডেট ও লোডিং চলছে — অনুগ্রহ করে কিছুক্ষণ অপেক্ষা করুন...", "System update & loading in progress — please wait a moment..."),
        versionLabel: cachedPkgVersion,
        reloadEpoch: curEpoch,
        screenLock: true,
        updateMode: "force",
        changelog: changelog || String(workspaceStore.liveUpdateStatus?.changelog || ""),
        targetBuildHash: String(workspaceStore.liveUpdateStatus?.targetBuildHash || ""),
        updatedAt: Date.now(),
        updatedBy: claims.username,
      };
    } else if (action === "finish_ready" || action === "force_update") {
      const effectiveMode: "optional" | "force" = action === "force_update" ? "force" : reqMode;
      workspaceStore.liveUpdateStatus = {
        stage: "ready",
        message: customMsg || (effectiveMode === "force"
          ? tSrv(lang, "গুরুত্বপূর্ণ সিস্টেম আপডেট এসেছে! সফটওয়্যার ব্যবহার করতে এখনই আপডেট নিন।", "A mandatory update is required! Please update now to continue.")
          : tSrv(lang, "নতুন আপডেট যুক্ত হয়েছে! সর্বশেষ ফিচার পেতে এখনই আপডেট নিন বা পরে দিন।", "New update ready! Update now or choose Not Now to update later.")),
        versionLabel: cachedPkgVersion,
        reloadEpoch: curEpoch + 1,
        screenLock: false,
        updateMode: effectiveMode,
        changelog: changelog || String(workspaceStore.liveUpdateStatus?.changelog || ""),
        targetBuildHash: buildHash,
        updatedAt: Date.now(),
        updatedBy: claims.username,
      };
    } else if (action === "clear" || action === "stop_screen_lock") {
      workspaceStore.liveUpdateStatus = {
        stage: "idle",
        message: "",
        versionLabel: cachedPkgVersion,
        reloadEpoch: curEpoch,
        screenLock: false,
        updateMode: "optional",
        changelog: String(workspaceStore.liveUpdateStatus?.changelog || ""),
        targetBuildHash: buildHash,
        updatedAt: Date.now(),
        updatedBy: claims.username,
      };
    } else {
      res.status(400).json({ error: tSrv(lang, "সঠিক অ্যাকশন দিন (start_updating, start_screen_lock, finish_ready, force_update, clear)।", "Provide a valid action (start_updating, start_screen_lock, finish_ready, force_update, clear).") });
      return;
    }

    workspaceStore.lastDeployedBuildHash = buildHash;
    persistWorkspaceStore();
    broadcastTeamEvent({
      type: "app_update_status",
      buildHash,
      version: cachedPkgVersion,
      updateStatus: workspaceStore.liveUpdateStatus,
    });
    res.json({
      ok: true,
      buildHash,
      version: cachedPkgVersion,
      updateStatus: workspaceStore.liveUpdateStatus,
    });
  });

  app.get("/api/auth/status", (_req, res) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.json({
      ok: true,
      envAdminSet: Boolean(process.env.ADMIN_PASSCODE),
      adminClaimed: Boolean(workspaceStore.adminPassHash || process.env.ADMIN_PASSCODE),
      signupPolicy: String(workspaceStore.globalRules?.signupPolicy || "trial7"),
      maintenanceMode: Boolean(workspaceStore.globalRules?.maintenanceMode),
      subscriptionConfig: workspaceStore.subscriptionConfig,
      adminWhatsapp: getAdminWhatsappNumber(),
      emailVerifyConfigured: isEmailVerificationConfigured(),
      googleVerifyConfigured: Boolean(getFirebaseProjectId()),
      phoneAutoOtpConfigured: isSmsVerificationConfigured(),
      version: cachedPkgVersion,
      buildHash: getAppBuildHash(),
      updateStatus: workspaceStore.liveUpdateStatus,
    });
  });

  app.post("/api/auth/session", (req, res) => {
    const lang = reqLang(req);
    if (!isSameOriginCookieRequest(req)) {
      res.status(403).json({ ok: false, error: tSrv(lang, "অনুমোদিত নয়।", "Forbidden.") });
      return;
    }
    clearRememberCookie(req, res);
    if ((workspaceStore.rememberSessions || []).length > 0) {
      workspaceStore.rememberSessions = [];
      persistWorkspaceStore();
    }
    res.status(401).json({
      ok: false,
      requirePassword: true,
      error: tSrv(lang, "নিরাপত্তার জন্য পুনরায় পাসওয়ার্ড দিয়ে লগইন করুন।", "Please enter your password to sign in again."),
    });
  });

  interface HttpActiveSession {
    clientId: string;
    userId: string;
    username: string;
    name: string;
    role: string;
    ip: string;
    device: string;
    connectedAt: number;
    lastSeen: number;
    currentTab: string;
    location?: GeoLocationInfo;
  }
  const httpActiveSessions = new Map<string, HttpActiveSession>();
  const HTTP_SESSION_TTL_MS = 95000;
  const GEO_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
  const GEO_MAX_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
  const ipGeoCache = new Map<string, { data: GeoLocationInfo | null; expiresAt: number }>();
  const ipGeoInFlight = new Map<string, Promise<GeoLocationInfo | null>>();
  const userOptInGpsMap = new Map<string, GeoLocationInfo>();
  let broadcastLiveSessionsToAdmins: (immediate?: boolean) => void = () => {};

  function isPublicRoutableIp(rawIp: string): boolean {
    const clean = String(rawIp || "").trim().replace(/^::ffff:/, "");
    const ver = net.isIP(clean);
    if (ver === 4) {
      const parts = clean.split(".").map((n) => Number(n));
      if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return false;
      const [a, b] = parts;
      if (a === 0 || a === 10 || a === 127) return false;
      if (a === 169 && b === 254) return false;
      if (a === 172 && b >= 16 && b <= 31) return false;
      if (a === 192 && b === 168) return false;
      if (a === 100 && b >= 64 && b <= 127) return false;
      if (a >= 224) return false;
      return true;
    }
    if (ver === 6) {
      const low = clean.toLowerCase();
      if (low === "::" || low === "::1") return false;
      if (low.startsWith("fe80:") || low.startsWith("fc") || low.startsWith("fd")) return false;
      return true;
    }
    return false;
  }

  function getCachedIpGeo(rawIp: string): GeoLocationInfo | null {
    const clean = String(rawIp || "").trim().replace(/^::ffff:/, "");
    if (!isPublicRoutableIp(clean)) return null;
    const hit = ipGeoCache.get(clean);
    if (!hit) return null;
    if (hit.expiresAt < Date.now()) {
      ipGeoCache.delete(clean);
      return null;
    }
    return hit.data;
  }

  async function lookupIpGeo(rawIp: string): Promise<GeoLocationInfo | null> {
    const clean = String(rawIp || "").trim().replace(/^::ffff:/, "");
    if (!isPublicRoutableIp(clean)) return null;
    const cached = getCachedIpGeo(clean);
    if (cached) return cached;
    const existingHit = ipGeoCache.get(clean);
    if (existingHit && existingHit.expiresAt >= Date.now()) return existingHit.data;
    const pending = ipGeoInFlight.get(clean);
    if (pending) return pending;

    const job = (async (): Promise<GeoLocationInfo | null> => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 3500);
      try {
        // Strict allowlisted HTTPS lookup using validated IPv4/IPv6 only
        const resp = await fetch(`https://ipwho.is/${encodeURIComponent(clean)}`, {
          method: "GET",
          headers: { Accept: "application/json" },
          signal: ctrl.signal,
        });
        if (!resp.ok) {
          ipGeoCache.set(clean, { data: null, expiresAt: Date.now() + 10 * 60 * 1000 });
          return null;
        }
        const j = (await resp.json()) as Record<string, unknown>;
        const lat = Number(j?.latitude);
        const lng = Number(j?.longitude);
        if (!j?.success || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
          ipGeoCache.set(clean, { data: null, expiresAt: Date.now() + 10 * 60 * 1000 });
          return null;
        }
        const conn = (j.connection && typeof j.connection === "object" ? j.connection : {}) as Record<string, unknown>;
        const info: GeoLocationInfo = {
          lat: Number(lat.toFixed(5)),
          lng: Number(lng.toFixed(5)),
          city: String(j.city || "").trim().slice(0, 64),
          region: String(j.region || "").trim().slice(0, 64),
          country: String(j.country || "").trim().slice(0, 64),
          countryCode: String(j.country_code || "").trim().slice(0, 8),
          isp: String(conn.isp || conn.org || "").trim().slice(0, 80),
          source: "ip",
          updatedAt: Date.now(),
        };
        if (ipGeoCache.size >= 500) {
          const oldestKey = ipGeoCache.keys().next().value;
          if (oldestKey) ipGeoCache.delete(oldestKey);
        }
        ipGeoCache.set(clean, { data: info, expiresAt: Date.now() + GEO_CACHE_TTL_MS });
        return info;
      } catch {
        ipGeoCache.set(clean, { data: null, expiresAt: Date.now() + 5 * 60 * 1000 });
        return null;
      } finally {
        clearTimeout(timer);
        ipGeoInFlight.delete(clean);
      }
    })();
    ipGeoInFlight.set(clean, job);
    return job;
  }

  function resolveFreshGpsForUser(username: string): GeoLocationInfo | undefined {
    const uname = String(username || "").trim().toLowerCase();
    if (!uname) return undefined;
    const g = userOptInGpsMap.get(uname);
    if (!g) return undefined;
    if (Date.now() - g.updatedAt > GEO_MAX_RETENTION_MS) {
      userOptInGpsMap.delete(uname);
      return undefined;
    }
    return g;
  }

  function recordActiveHttpSession(req: express.Request, claims: AuthSessionClaims, currentTab?: string): void {
    const uname = String(claims.username || "").trim().toLowerCase();
    if (!uname) return;
    const now = Date.now();
    const prev = httpActiveSessions.get(uname);
    const cleanTab = typeof currentTab === "string" && currentTab.trim()
      ? currentTab.trim().slice(0, 48)
      : (prev?.currentTab || "dash");
    const acc = workspaceStore.accounts.find((a) => a.id === claims.id || a.username === uname);
    const ip = extractClientIp(req);
    const loc = resolveFreshGpsForUser(uname) || getCachedIpGeo(ip) || prev?.location;
    httpActiveSessions.set(uname, {
      clientId: prev?.clientId || `http_${uname}`,
      userId: String(claims.id || acc?.id || ""),
      username: uname,
      name: String(acc?.name || claims.name || uname).slice(0, 60),
      role: String(acc?.role || claims.role || "user"),
      ip,
      device: parseDeviceLabel(String(req.headers["user-agent"] || "")),
      connectedAt: prev?.connectedAt || now,
      lastSeen: now,
      currentTab: cleanTab,
      location: loc,
    });
    if (!loc && isPublicRoutableIp(ip)) {
      void lookupIpGeo(ip).then((geo) => {
        if (!geo) return;
        const cur = httpActiveSessions.get(uname);
        if (cur && cur.ip === ip && cur.location?.source !== "gps") {
          cur.location = geo;
          broadcastLiveSessionsToAdmins(false);
        }
      });
    }
  }

  app.post("/api/sessions/location", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ ok: false, error: tSrv(lang, "লগইন সেশন অনুমোদিত নয়।", "Unauthorized session.") });
      return;
    }
    const uname = String(claims.username || "").trim().toLowerCase();
    if (!uname) {
      res.status(400).json({ ok: false, error: tSrv(lang, "ইউজার পাওয়া যায়নি।", "User not found.") });
      return;
    }
    if (req.body?.clear === true) {
      userOptInGpsMap.delete(uname);
      const hs = httpActiveSessions.get(uname);
      if (hs && hs.location?.source === "gps") {
        hs.location = getCachedIpGeo(hs.ip) || undefined;
      }
      teamPeers.forEach((p) => {
        if (String(p.username || "").toLowerCase() === uname && p.location?.source === "gps") {
          p.location = getCachedIpGeo(p.ip) || undefined;
        }
      });
      broadcastLiveSessionsToAdmins(true);
      res.json({ ok: true, cleared: true });
      return;
    }
    const lat = Number(req.body?.lat);
    const lng = Number(req.body?.lng);
    const accRaw = Number(req.body?.accuracy);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      res.status(400).json({ ok: false, error: tSrv(lang, "সঠিক অক্ষাংশ ও দ্রাঘিমাংশ পাওয়া যায়নি।", "Invalid coordinates.") });
      return;
    }
    const geo: GeoLocationInfo = {
      lat: Number(lat.toFixed(5)),
      lng: Number(lng.toFixed(5)),
      accuracy: Number.isFinite(accRaw) && accRaw > 0 ? Math.min(50000, Math.round(accRaw)) : undefined,
      source: "gps",
      updatedAt: Date.now(),
    };
    const ipGeo = getCachedIpGeo(extractClientIp(req));
    if (ipGeo) {
      geo.city = ipGeo.city;
      geo.region = ipGeo.region;
      geo.country = ipGeo.country;
      geo.countryCode = ipGeo.countryCode;
    }
    userOptInGpsMap.set(uname, geo);
    const hs = httpActiveSessions.get(uname);
    if (hs) hs.location = geo;
    teamPeers.forEach((p) => {
      if (String(p.username || "").toLowerCase() === uname) {
        p.location = geo;
      }
    });
    const recentAud = (communityStore.moderation.loginAudit || []).find((a) => String(a.username || "").toLowerCase() === uname);
    if (recentAud) {
      recentAud.location = geo;
      persistCommunityStore();
    }
    broadcastLiveSessionsToAdmins(true);
    res.json({ ok: true, location: geo });
  });

  app.post("/api/sessions/ping", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ ok: false, forceLogout: true, error: tSrv(lang, "সেশন অনুমোদিত নয়।", "Session unauthorized.") });
      return;
    }
    const activeCheck = verifyActiveServerAccount(claims, lang);
    if (!activeCheck.ok) {
      const uname = String(claims.username || "").toLowerCase();
      if (uname) httpActiveSessions.delete(uname);
      broadcastLiveSessionsToAdmins(true);
      res.status(activeCheck.status).json({
        ok: false,
        error: activeCheck.error,
        forceLogout: true,
        subscriptionExpired: Boolean(activeCheck.subscriptionExpired),
        account: activeCheck.account,
      });
      return;
    }
    const tab = typeof req.body?.currentTab === "string" ? req.body.currentTab : undefined;
    recordActiveHttpSession(req, claims, tab);
    broadcastLiveSessionsToAdmins(false);
    res.json({ ok: true, ts: Date.now() });
  });

  app.post("/api/auth/logout", (req, res) => {
    const lang = reqLang(req);
    if (!isSameOriginCookieRequest(req)) {
      res.status(403).json({ ok: false, error: tSrv(lang, "অনুমোদিত নয়।", "Forbidden.") });
      return;
    }
    const claims = extractBearer(req);
    if (claims?.username) {
      httpActiveSessions.delete(String(claims.username).toLowerCase());
      broadcastLiveSessionsToAdmins(true);
    }
    clearRememberCookie(req, res);
    res.json({ ok: true });
  });

  app.post("/api/auth/claim-admin", (req, res) => {
    const lang = reqLang(req);
    if (process.env.ADMIN_PASSCODE || workspaceStore.adminPassHash) {
      res.status(409).json({ error: tSrv(lang, "সুপার অ্যাডমিন পাসওয়ার্ড ইতিমধ্যেই নির্ধারণ করা হয়েছে।", "Super Admin password is already set.") });
      return;
    }
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "admin@example.com";
    const phone = typeof req.body?.phone === "string" ? req.body.phone.trim() : "01700000000";
    if (password.length < 6) {
      res.status(400).json({ error: tSrv(lang, "কমপক্ষে ৬ অক্ষরের শক্তিশালী পাসওয়ার্ড দিন।", "Password must be at least 6 characters.") });
      return;
    }
    workspaceStore.adminPassHash = hashServerPass(password);
    workspaceStore.adminProfile = {
      name: "Super Admin",
      email: email || "admin@example.com",
      phone: phone || "01700000000",
      pic: "",
    };
    persistWorkspaceStore();
    const account = buildSuperAdminAccountPayload();
    const rememberMe = false;
    clearRememberCookie(req, res);
    const token = signAuthToken({ id: account.id, username: account.username, role: account.role, name: account.name });
    res.json({ ok: true, token, account, rememberMe });
  });

  const recoverOtpIpTracker = new Map<string, number[]>();

  app.post("/api/auth/recover/send-otp", async (req, res) => {
    const lang = reqLang(req);
    const ipStatus = getActiveIpBlock(req);
    if (ipStatus.blocked) {
      const minsLeft = Math.max(1, Math.ceil((ipStatus.until - Date.now()) / 60000));
      res.status(429).json({ error: tSrv(lang, `নিরাপত্তার জন্য এই IP সাময়িক ব্লক করা হয়েছে (${minsLeft} মিনিট পর চেষ্টা করুন)।`, `This IP is temporarily blocked for security (${minsLeft}m remaining).`) });
      return;
    }
    if (!isEmailVerificationConfigured()) {
      res.status(400).json({
        emailNotConfigured: true,
        error: tSrv(
          lang,
          "সার্ভারে Gmail ইমেইল সার্ভিস (BREVO_API_KEY / RESEND_API_KEY / EMAIL_WEBHOOK_URL বা Gmail App Password) সেটআপ করা নেই — আপাতত মোবাইল নম্বর বা Google দিয়ে যাচাই করুন।",
          "Server email sending (BREVO_API_KEY / RESEND_API_KEY / EMAIL_WEBHOOK_URL or Gmail App Password) is not configured — use Mobile or Google verification instead."
        ),
      });
      return;
    }
    const now = Date.now();
    const recentIp = (recoverOtpIpTracker.get(ipStatus.ip) || []).filter((t) => now - t < 15 * 60 * 1000);
    if (recentIp.length >= 6) {
      res.status(429).json({ error: tSrv(lang, "অতিরিক্ত কোড পাঠানোর চেষ্টা হয়েছে — ১৫ মিনিট পর আবার চেষ্টা করুন।", "Too many OTP requests — please try again in 15 minutes.") });
      return;
    }
    const mode = String(req.body?.mode || "password").trim() === "username" ? "username" : "password";
    const rawEmail = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    if (!rawEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)) {
      res.status(400).json({ error: tSrv(lang, "সঠিক রেজিস্টার্ড Gmail / ইমেইল দিন।", "Please enter a valid registered email address.") });
      return;
    }
    const emailCanon = canonicalEmailKey(rawEmail);
    if (!emailCanon || emailCanon === "admin@example.com") {
      res.status(400).json({ error: tSrv(lang, "সঠিক ব্যক্তিগত রেজিস্টার্ড ইমেইল দিন।", "Please enter your real registered email address.") });
      return;
    }

    const matchedAcc = workspaceStore.accounts.find((a) => {
      const aCanon = canonicalEmailKey(a.email);
      return Boolean((aCanon && aCanon === emailCanon) || String(a.email || "").trim().toLowerCase() === rawEmail);
    });
    const saEmail = String(workspaceStore.adminProfile?.email || "").trim().toLowerCase();
    const saEmailCanon = canonicalEmailKey(saEmail);
    const saMatch = !matchedAcc && Boolean(saEmail && saEmail !== "admin@example.com" && (saEmailCanon === emailCanon || saEmail === rawEmail));

    if (!matchedAcc && !saMatch) {
      recordFailedLoginAttempt(req, rawEmail, "Password reset OTP unknown email");
      res.status(404).json({ error: tSrv(lang, "এই ইমেইল দিয়ে কোনো অ্যাকাউন্ট খুঁজে পাওয়া যায়নি!", "No account found with this email address!") });
      return;
    }

    const targetEmail = saMatch ? saEmail : String(matchedAcc!.email || rawEmail).trim().toLowerCase();
    const recipientName = saMatch ? String(workspaceStore.adminProfile?.name || "Super Admin") : String(matchedAcc!.name || "");
    const targetUserId = saMatch ? "legacy-super-admin" : matchedAcc!.id;

    workspaceStore.verificationChallenges = workspaceStore.verificationChallenges || {};
    const cKey = `recover:${emailCanon}`;
    const prev = workspaceStore.verificationChallenges[cKey];
    if (prev && now - prev.lastSentAt < 45000) {
      const waitSec = Math.ceil((45000 - (now - prev.lastSentAt)) / 1000);
      res.status(429).json({ error: tSrv(lang, `আবার কোড পাঠাতে ${waitSec} সেকেন্ড অপেক্ষা করুন।`, `Please wait ${waitSec}s before sending another code.`) });
      return;
    }

    recentIp.push(now);
    recoverOtpIpTracker.set(ipStatus.ip, recentIp);

    const code = String(crypto.randomInt(100000, 1000000));
    workspaceStore.verificationChallenges[cKey] = {
      userId: targetUserId,
      channel: "email",
      target: targetEmail,
      codeHash: hashVerificationOtp("recover", "email", emailCanon, code),
      exp: now + 10 * 60 * 1000,
      attempts: 0,
      lastSentAt: now,
    };
    persistWorkspaceStore();

    const sent = await dispatchPasswordResetOtp(targetEmail, code, lang, recipientName, mode);
    if (!sent.ok) {
      delete workspaceStore.verificationChallenges[cKey];
      persistWorkspaceStore();
      res.status(502).json({ error: sent.error || tSrv(lang, "Gmail-এ কোড পাঠানো যায়নি।", "Failed to send code to Gmail.") });
      return;
    }

    res.json({ ok: true, maskedTarget: maskEmailAddress(targetEmail) });
  });

  app.post("/api/auth/recover", async (req, res) => {
    const lang = reqLang(req);
    const ipStatus = getActiveIpBlock(req);
    if (ipStatus.blocked) {
      const minsLeft = Math.max(1, Math.ceil((ipStatus.until - Date.now()) / 60000));
      res.status(429).json({ error: tSrv(lang, `নিরাপত্তার জন্য এই IP সাময়িক ব্লক করা হয়েছে (${minsLeft} মিনিট পর চেষ্টা করুন)।`, `This IP is temporarily blocked for security (${minsLeft}m remaining).`) });
      return;
    }
    const mode = String(req.body?.mode || "password").trim() === "username" ? "username" : "password";
    const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const phone = typeof req.body?.phone === "string" ? req.body.phone.trim() : "";
    const emailOtp = typeof req.body?.emailOtp === "string" ? req.body.emailOtp.replace(/\s+/g, "") : "";
    const googleIdToken = typeof req.body?.googleIdToken === "string" ? req.body.googleIdToken.trim() : "";
    const newPassword = typeof req.body?.newPassword === "string" ? req.body.newPassword : "";
    const totpCode = typeof req.body?.totpCode === "string" ? req.body.totpCode.trim() : "";
    const rawMethod = String(req.body?.verifyMethod || "").trim().toLowerCase();
    const verifyMethod: "email_otp" | "google" | "phone" =
      rawMethod === "google" || (googleIdToken && !phone)
        ? "google"
        : rawMethod === "email_otp" || (emailOtp && !phone)
          ? "email_otp"
          : "phone";

    let emailCanon = canonicalEmailKey(email);
    let verifiedGoogleEmail: { email: string; canonical: string; uid: string } | null = null;
    if (verifyMethod === "google") {
      if (!googleIdToken) {
        res.status(400).json({ error: tSrv(lang, "প্রথমে Google দিয়ে আপনার Gmail যাচাই করুন।", "Verify your Gmail with Google first.") });
        return;
      }
      const gRes = await verifyFirebaseGoogleIdToken(googleIdToken, lang);
      if (!gRes.ok) {
        res.status(400).json({ error: gRes.error || tSrv(lang, "Google Gmail যাচাই ব্যর্থ হয়েছে।", "Google Gmail verification failed.") });
        return;
      }
      if (email && canonicalEmailKey(email) !== gRes.canonical) {
        res.status(400).json({ error: tSrv(lang, "Google-এ যাচাই করা Gmail আর ফর্মের ইমেইল এক হতে হবে।", "Verified Google email must match the entered email.") });
        return;
      }
      verifiedGoogleEmail = { email: gRes.email, canonical: gRes.canonical, uid: gRes.uid };
      emailCanon = gRes.canonical;
    } else {
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        res.status(400).json({ error: tSrv(lang, "রেজিস্টার্ড ইমেইল / Gmail দিন।", "Enter your registered email address.") });
        return;
      }
      if (!emailCanon || emailCanon === "admin@example.com") {
        res.status(400).json({ error: tSrv(lang, "সঠিক ব্যক্তিগত রেজিস্টার্ড ইমেইল দিন।", "Please enter a valid registered email address.") });
        return;
      }
    }

    let matchedAcc: ServerAccount | undefined;
    let saMatch = false;
    const saEmail = String(workspaceStore.adminProfile?.email || "").trim().toLowerCase();
    const saPhone = String(workspaceStore.adminProfile?.phone || "").trim();
    const saEmailCanon = canonicalEmailKey(saEmail);
    const saPhoneKey = normalizePhoneMatchKey(saPhone);

    if (verifyMethod === "phone") {
      if (!phone) {
        res.status(400).json({ error: tSrv(lang, "রেজিস্টার্ড ইমেইল ও মোবাইল নম্বর দিন।", "Enter your registered email and mobile number.") });
        return;
      }
      const phoneKey = normalizePhoneMatchKey(phone);
      if (phone === "01700000000" || phoneKey === "8801700000000" || phoneKey.length < 8) {
        res.status(400).json({ error: tSrv(lang, "সঠিক ব্যক্তিগত রেজিস্টার্ড ইমেইল ও মোবাইল নম্বর দিন।", "Please enter a valid registered email and mobile number.") });
        return;
      }
      matchedAcc = workspaceStore.accounts.find((a) => {
        const aEmailCanon = canonicalEmailKey(a.email);
        const aPhoneKey = normalizePhoneMatchKey(a.phone);
        const emailMatch = Boolean(aEmailCanon && aEmailCanon === emailCanon);
        const phoneMatch = Boolean(aPhoneKey && phoneKey === aPhoneKey) || (String(a.phone || "").trim() === phone);
        return emailMatch && phoneMatch;
      });
      saMatch = !matchedAcc
        && Boolean(saEmail && saEmail !== "admin@example.com" && saEmailCanon === emailCanon)
        && Boolean(saPhone && saPhone !== "01700000000" && ((saPhoneKey && saPhoneKey === phoneKey) || saPhone === phone));
      if (!matchedAcc && !saMatch) {
        recordFailedLoginAttempt(req, email, "Account recovery mismatch");
        res.status(404).json({ error: tSrv(lang, "ইমেইল ও মোবাইল নম্বর কোনো অ্যাকাউন্টের সাথে মিলছে না!", "Email and mobile number do not match any account!") });
        return;
      }
    } else {
      const lookupEmail = verifiedGoogleEmail ? verifiedGoogleEmail.email : email;
      matchedAcc = workspaceStore.accounts.find((a) => {
        const aEmailCanon = canonicalEmailKey(a.email);
        return Boolean((aEmailCanon && aEmailCanon === emailCanon) || String(a.email || "").trim().toLowerCase() === lookupEmail);
      });
      saMatch = !matchedAcc
        && Boolean(saEmail && saEmail !== "admin@example.com" && (saEmailCanon === emailCanon || saEmail === lookupEmail));
      if (!matchedAcc && !saMatch) {
        recordFailedLoginAttempt(req, lookupEmail, "Account recovery email mismatch");
        res.status(404).json({ error: tSrv(lang, "এই ইমেইল দিয়ে কোনো অ্যাকাউন্ট খুঁজে পাওয়া যায়নি!", "No account found with this email address!") });
        return;
      }
    }

    if (mode === "password" && newPassword.length < 6) {
      res.status(400).json({ error: tSrv(lang, "নতুন পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।", "New password must be at least 6 characters.") });
      return;
    }

    let otpChallengeKey = "";
    if (verifyMethod === "email_otp") {
      if (!isEmailVerificationConfigured()) {
        res.status(400).json({ error: tSrv(lang, "সার্ভারে Gmail OTP পাঠানো চালু নেই।", "Gmail OTP sending is not configured on the server.") });
        return;
      }
      otpChallengeKey = `recover:${emailCanon}`;
      const chal = workspaceStore.verificationChallenges?.[otpChallengeKey];
      if (!chal || Date.now() > chal.exp) {
        if (workspaceStore.verificationChallenges && chal) {
          delete workspaceStore.verificationChallenges[otpChallengeKey];
          persistWorkspaceStore();
        }
        res.status(400).json({ error: tSrv(lang, "Gmail কোডটির মেয়াদ শেষ বা পাঠানো হয়নি — আবার 'কোড পাঠান' চাপুন।", "Gmail code expired or not sent — please request a new code.") });
        return;
      }
      if (chal.attempts >= 5) {
        delete workspaceStore.verificationChallenges![otpChallengeKey];
        persistWorkspaceStore();
        res.status(429).json({ error: tSrv(lang, "অনেকবার ভুল কোড দিয়েছেন — আবার নতুন কোড পাঠান।", "Too many wrong code attempts — send a new code.") });
        return;
      }
      const expectedHash = hashVerificationOtp("recover", "email", emailCanon, emailOtp);
      if (!/^\d{6}$/.test(emailOtp) || !timingSafeStrEqual(expectedHash, chal.codeHash)) {
        chal.attempts += 1;
        persistWorkspaceStore();
        recordFailedLoginAttempt(req, email, "Invalid recovery email OTP");
        res.status(400).json({ error: tSrv(lang, "Gmail-এ পাঠানো ৬ সংখ্যার কোডটি সঠিক নয়।", "Invalid 6-digit Gmail code.") });
        return;
      }
    }

    if (saMatch) {
      if (workspaceStore.adminTwoFactor?.enabled) {
        if (!totpCode) {
          res.status(401).json({
            ok: false,
            require2fa: true,
            error: tSrv(lang, "সুপার অ্যাডমিন অ্যাকাউন্টে 2FA চালু আছে — Authenticator/রিকভারি কোড দিন 🔐", "2FA is enabled — enter your Authenticator or recovery code 🔐"),
          });
          return;
        }
        const check2fa = verifyTwoFactorForConfig(workspaceStore.adminTwoFactor, totpCode);
        if (!check2fa.valid) {
          recordFailedLoginAttempt(req, getSuperAdminUsername(), "Invalid recovery 2FA code");
          res.status(401).json({
            ok: false,
            require2fa: true,
            error: tSrv(lang, "2FA কোডটি সঠিক নয় বা মেয়াদ শেষ হয়েছে।", "Invalid or expired 2FA code."),
          });
          return;
        }
      }
      if (otpChallengeKey && workspaceStore.verificationChallenges) {
        delete workspaceStore.verificationChallenges[otpChallengeKey];
      }
      if (mode === "username") {
        persistWorkspaceStore();
        res.json({ ok: true, mode: "username", username: getSuperAdminUsername() });
        return;
      }
      workspaceStore.adminPassHash = hashServerPass(newPassword);
      workspaceStore.adminPassEnvDigest = getEnvAdminDigest();
      revokeUserRememberSessions({ userId: "legacy-super-admin" });
      persistWorkspaceStore();
      res.json({ ok: true, mode: "password", username: getSuperAdminUsername(), isSuperAdmin: true });
      return;
    }

    const acc = matchedAcc!;
    if (acc.twoFactor?.enabled) {
      if (!totpCode) {
        res.status(401).json({
          ok: false,
          require2fa: true,
          error: tSrv(lang, "এই অ্যাকাউন্টে 2FA চালু আছে — Authenticator/রিকভারি কোড দিন 🔐", "2FA is enabled — enter your Authenticator or recovery code 🔐"),
        });
        return;
      }
      const check2fa = verifyTwoFactorForConfig(acc.twoFactor, totpCode);
      if (!check2fa.valid) {
        recordFailedLoginAttempt(req, acc.username, "Invalid recovery 2FA code");
        res.status(401).json({
          ok: false,
          require2fa: true,
          error: tSrv(lang, "2FA কোডটি সঠিক নয় বা মেয়াদ শেষ হয়েছে।", "Invalid or expired 2FA code."),
        });
        return;
      }
    }
    if (otpChallengeKey && workspaceStore.verificationChallenges) {
      delete workspaceStore.verificationChallenges[otpChallengeKey];
    }
    if (verifyMethod === "email_otp" || verifyMethod === "google") {
      acc.emailVerified = true;
      acc.emailVerifiedAt = acc.emailVerifiedAt || Date.now();
    }
    if (mode === "username") {
      persistWorkspaceStore();
      res.json({ ok: true, mode: "username", username: acc.username });
      return;
    }
    acc.passwordHash = hashServerPass(newPassword);
    delete acc.legacyPassHash;
    acc.updatedAt = Date.now();
    revokeUserRememberSessions({ userId: acc.id });
    persistWorkspaceStore();
    res.json({ ok: true, mode: "password", username: acc.username, isSuperAdmin: false });
  });

  const ipFailTracker = new Map<string, number[]>();
  function getActiveIpBlock(req: express.Request): { blocked: boolean; ip: string; until: number; reason: string } {
    const ip = extractClientIp(req);
    const blk = communityStore.moderation.blockedIps?.[ip];
    if (blk && Number(blk.until) > Date.now()) {
      return { blocked: true, ip, until: Number(blk.until), reason: blk.reason || "Too many failed attempts" };
    }
    if (blk && Number(blk.until) <= Date.now()) {
      delete communityStore.moderation.blockedIps[ip];
      persistCommunityStore();
    }
    return { blocked: false, ip, until: 0, reason: "" };
  }
  function recordFailedLoginAttempt(req: express.Request, identity: string, reason: string) {
    const ip = extractClientIp(req);
    const ua = String(req.headers["user-agent"] || "");
    const now = Date.now();
    communityStore.moderation.failedLogins = [
      {
        id: `fl_${now.toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
        identity: String(identity || "").slice(0, 60),
        ip,
        device: parseDeviceLabel(ua),
        reason: String(reason || "Invalid password").slice(0, 100),
        ts: now,
        time: fmtSrvTime("en", now),
      },
      ...(communityStore.moderation.failedLogins || []),
    ].slice(0, 150);
    const recent = (ipFailTracker.get(ip) || []).filter((t) => now - t < 10 * 60 * 1000);
    recent.push(now);
    ipFailTracker.set(ip, recent);
    if (recent.length >= 8) {
      communityStore.moderation.blockedIps[ip] = {
        until: now + 15 * 60 * 1000,
        reason: `Auto-blocked after ${recent.length} failed login attempts`,
        by: "auto_security",
        ts: now,
      };
      ipFailTracker.delete(ip);
    }
    persistCommunityStore();
  }

  app.post("/api/auth/login", (req, res) => {
    const lang = reqLang(req);
    const ipStatus = getActiveIpBlock(req);
    if (ipStatus.blocked) {
      const minsLeft = Math.max(1, Math.ceil((ipStatus.until - Date.now()) / 60000));
      res.status(429).json({ error: tSrv(lang, `নিরাপত্তার জন্য এই IP সাময়িক ব্লক করা হয়েছে (${minsLeft} মিনিট পর চেষ্টা করুন)।`, `This IP is temporarily blocked for security (${minsLeft}m remaining).`) });
      return;
    }
    const identity = typeof req.body?.identity === "string" ? req.body.identity.trim().toLowerCase() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    const rememberMe = false;
    if (!identity || !password) {
      res.status(400).json({ error: tSrv(lang, "ইউজারনেম এবং পাসওয়ার্ড দিন।", "Please enter username and password.") });
      return;
    }

    // 1) Super Admin authentication (username, or unique non-placeholder email/phone)
    const currentSuperAdminUsername = getSuperAdminUsername();
    const saEmailCanon = canonicalEmailKey(String(workspaceStore.adminProfile?.email || ""));
    const saPhoneKey = normalizePhoneMatchKey(String(workspaceStore.adminProfile?.phone || ""));
    const identCanonForSa = canonicalEmailKey(identity);
    const identPhoneForSa = normalizePhoneMatchKey(identity);
    const saEmailMatches = Boolean(
      identity.includes("@")
      && saEmailCanon
      && saEmailCanon !== "admin@example.com"
      && identCanonForSa === saEmailCanon
      && !workspaceStore.accounts.some((a) => canonicalEmailKey(a.email) === saEmailCanon)
    );
    const saPhoneMatches = Boolean(
      saPhoneKey.length >= 8
      && saPhoneKey !== "8801700000000"
      && identPhoneForSa === saPhoneKey
      && !workspaceStore.accounts.some((a) => normalizePhoneMatchKey(a.phone) === saPhoneKey)
    );
    const saUsernameMatches = identity === currentSuperAdminUsername
      || (identity === "admin" && !workspaceStore.accounts.some((a) => String(a.username || "").trim().toLowerCase() === "admin"));
    if (saUsernameMatches || saEmailMatches || saPhoneMatches) {
      const trustedList = Array.isArray(workspaceStore.trustedAdminIps) ? workspaceStore.trustedAdminIps.filter(Boolean) : [];
      if (trustedList.length > 0 && process.env.ADMIN_BYPASS_IP_GUARD !== "true") {
        const callerIp = extractClientIp(req);
        if (!trustedList.includes(callerIp)) {
          recordFailedLoginAttempt(req, currentSuperAdminUsername, "Blocked by Trusted IP Guard");
          res.status(403).json({ error: tSrv(lang, `Trusted IP গার্ড চালু আছে — আপনার IP (${callerIp}) অনুমোদিত তালিকায় নেই 🔒`, `Trusted IP Guard enabled — your IP (${callerIp}) is not allowlisted 🔒`) });
          return;
        }
      }
      if (!isSuperAdminPasswordConfigured()) {
        res.status(409).json({ error: tSrv(lang, "প্রথমবার সুপার অ্যাডমিন পাসওয়ার্ড সেট করুন।", "Set up the Super Admin password first."), needsAdminClaim: true });
        return;
      }
      const passCheck = verifySuperAdminPassword(password);
      if (!passCheck.valid) {
        recordFailedLoginAttempt(req, identity, "Wrong Super Admin password");
        res.status(401).json({ error: tSrv(lang, "সুপার অ্যাডমিন পাসওয়ার্ড সঠিক নয়।", "Incorrect Super Admin password.") });
        return;
      }
      if (passCheck.envOverrideSync) {
        workspaceStore.adminPassHash = "";
        workspaceStore.adminPassEnvDigest = "";
      }

      const totpCode = typeof req.body?.totpCode === "string" ? req.body.totpCode.trim() : "";
      if (workspaceStore.adminTwoFactor?.enabled) {
        if (!totpCode) {
          res.status(401).json({
            ok: false,
            require2fa: true,
            error: tSrv(lang, "Authenticator অ্যাপ থেকে ৬ সংখ্যার 2FA কোড অথবা রিকভারি কোড দিন 🔐", "Enter your 6-digit 2FA Authenticator or recovery code 🔐"),
          });
          return;
        }
        const check2fa = verifyTwoFactorForConfig(workspaceStore.adminTwoFactor, totpCode);
        if (!check2fa.valid) {
          recordFailedLoginAttempt(req, "admin", "Invalid 2FA code");
          res.status(401).json({
            ok: false,
            require2fa: true,
            error: tSrv(lang, "2FA কোডটি সঠিক নয় বা মেয়াদ শেষ হয়েছে।", "Invalid or expired 2FA code."),
          });
          return;
        }
      }

      const adminSecretPassConfigured = String(workspaceStore.globalRules?.adminSecretPass || process.env.ADMIN_SECRET_PASS || "").trim();
      if (adminSecretPassConfigured) {
        const reqSecretPass = typeof req.body?.adminSecretPass === "string" ? req.body.adminSecretPass.trim() : "";
        if (!reqSecretPass) {
          res.status(401).json({
            ok: false,
            requireAdminSecretPass: true,
            error: tSrv(lang, "অ্যাডমিন সিক্রেট পাসওয়ার্ড দিন 🔐", "Enter Admin Secret Password 🔐"),
          });
          return;
        }
        if (!timingSafeStrEqual(reqSecretPass, adminSecretPassConfigured)) {
          recordFailedLoginAttempt(req, "admin", "Incorrect Admin Secret Password");
          res.status(401).json({
            ok: false,
            requireAdminSecretPass: true,
            error: tSrv(lang, "অ্যাডমিন সিক্রেট পাসওয়ার্ড সঠিক নয়।", "Incorrect Admin Secret Password."),
          });
          return;
        }
      }

      ipFailTracker.delete(ipStatus.ip);
      const nowStr = fmtSrvTime("en");
      workspaceStore.superAdminMeta = {
        ...workspaceStore.superAdminMeta,
        lastLogin: nowStr,
        loginCount: Number(workspaceStore.superAdminMeta?.loginCount || 0) + 1,
      };
      const account = buildSuperAdminAccountPayload();
      clearRememberCookie(req, res);
      persistWorkspaceStore();
      const token = signAuthToken({ id: account.id, username: account.username, role: account.role, name: account.name });
      res.json({ ok: true, token, account, rememberMe });
      return;
    }

    // 2) Registered accounts lookup
    const identCanonEmail = canonicalEmailKey(identity);
    const identPhoneKey = normalizePhoneMatchKey(identity);
    const acc = workspaceStore.accounts.find((a) =>
      String(a.username || "").trim().toLowerCase() === identity
      || String(a.email || "").trim().toLowerCase() === identity
      || (identity.includes("@") && canonicalEmailKey(a.email) === identCanonEmail)
      || String(a.phone || "").trim().toLowerCase() === identity
      || (identPhoneKey.length >= 8 && normalizePhoneMatchKey(a.phone) === identPhoneKey)
    );
    let passMatched = Boolean(acc && verifyServerPass(password, acc.passwordHash));
    if (!passMatched && acc?.legacyPassHash && verifyLegacyClientPass(password, acc.legacyPassHash)) {
      passMatched = true;
      acc.passwordHash = hashServerPass(password);
      delete acc.legacyPassHash;
      acc.updatedAt = Date.now();
      persistWorkspaceStore();
    }
    if (!acc || !passMatched) {
      recordFailedLoginAttempt(req, identity, acc ? "Wrong password" : "Unknown username/email");
      res.status(401).json({ error: tSrv(lang, "লগইন তথ্য সঠিক নয়।", "Invalid login credentials.") });
      return;
    }
    if (acc.status === "suspended") {
      const rTxt = String(acc.statusReason || "").trim();
      res.status(403).json({
        error: rTxt
          ? tSrv(lang, `অ্যাকাউন্ট ব্লক (Suspended) করা আছে। কারণ: ${rTxt}`, `Account is suspended. Reason: ${rTxt}`)
          : tSrv(lang, "অ্যাকাউন্ট ব্লক (Suspended) করা আছে।", "Account is suspended."),
      });
      return;
    }
    if (acc.status === "pending") {
      res.status(403).json({ error: tSrv(lang, "আপনার অ্যাকাউন্টটি অ্যাডমিন অনুমোদনের অপেক্ষায় আছে ⏳", "Your account is pending admin approval ⏳") });
      return;
    }
    if (acc.ownerAccountId) {
      const owner = workspaceStore.accounts.find((a) => a.id === acc.ownerAccountId);
      if (!owner || owner.status === "suspended") {
        const oReason = owner ? String(owner.statusReason || "").trim() : "";
        res.status(403).json({
          error: oReason
            ? tSrv(lang, `মূল এজেন্সি অ্যাকাউন্ট ব্লক থাকায় সাব-অ্যাকাউন্ট দিয়ে লগইন করা যাচ্ছে না। কারণ: ${oReason}`, `Parent agency account is suspended. Reason: ${oReason}`)
            : tSrv(lang, "মূল এজেন্সি অ্যাকাউন্ট ব্লক থাকায় সাব-অ্যাকাউন্ট দিয়ে লগইন করা যাচ্ছে না।", "Parent agency account is unavailable or suspended."),
        });
        return;
      }
      if (owner.status === "pending") {
        res.status(403).json({ error: tSrv(lang, "মূল এজেন্সি অ্যাকাউন্ট এখনো অনুমোদিত হয়নি।", "Parent agency account is pending approval.") });
        return;
      }
      if (isServerAccountExpired(owner)) {
        res.status(403).json({
          error: tSrv(lang, `এজেন্সি মালিকের সাবস্ক্রিপশন মেয়াদ (${owner.expiryDate}) শেষ হওয়ায় সাব-অ্যাকাউন্ট অটো-লক হয়েছে 🔒`, `Parent agency subscription expired on (${owner.expiryDate}) — sub-account locked 🔒`),
        });
        return;
      }
    } else if (isServerAccountExpired(acc)) {
      res.status(403).json({
        error: tSrv(lang, `আপনার ফ্রি ট্রায়াল / সাবস্ক্রিপশন মেয়াদ (${acc.expiryDate}) শেষ হওয়ায় অ্যাকাউন্ট অটো-লক হয়েছে 🔒`, `Your free trial / subscription expired on (${acc.expiryDate}) — account auto-locked 🔒`),
        subscriptionExpired: true,
        account: sanitizeAccountForClient(acc),
        subscriptionConfig: workspaceStore.subscriptionConfig,
      });
      return;
    }

    const totpCode = typeof req.body?.totpCode === "string" ? req.body.totpCode.trim() : "";
    if (acc.twoFactor?.enabled) {
      if (!totpCode) {
        res.status(401).json({
          ok: false,
          require2fa: true,
          error: tSrv(lang, "Authenticator অ্যাপ থেকে ৬ সংখ্যার 2FA কোড অথবা রিকভারি কোড দিন 🔐", "Enter your 6-digit 2FA Authenticator or recovery code 🔐"),
        });
        return;
      }
      const check2fa = verifyTwoFactorForConfig(acc.twoFactor, totpCode);
      if (!check2fa.valid) {
        recordFailedLoginAttempt(req, acc.username, "Invalid 2FA code");
        res.status(401).json({
          ok: false,
          require2fa: true,
          error: tSrv(lang, "2FA কোডটি সঠিক নয় বা মেয়াদ শেষ হয়েছে।", "Invalid or expired 2FA code."),
        });
        return;
      }
    }

    acc.lastLogin = fmtSrvTime("en");
    acc.loginCount = Number(acc.loginCount || 0) + 1;
    acc.updatedAt = Date.now();
    clearRememberCookie(req, res);
    persistWorkspaceStore();

    const token = signAuthToken({ id: acc.id, username: acc.username, role: acc.role, name: acc.name });
    res.json({ ok: true, token, account: sanitizeAccountForClient(acc), rememberMe, subscriptionConfig: workspaceStore.subscriptionConfig });
  });

  const signupOtpIpTracker = new Map<string, number[]>();

  app.post("/api/auth/register/send-otp", async (req, res) => {
    const lang = reqLang(req);
    const ipStatus = getActiveIpBlock(req);
    if (ipStatus.blocked) {
      res.status(429).json({ error: tSrv(lang, "নিরাপত্তার জন্য সাময়িক অপেক্ষা করুন।", "Temporarily blocked for security.") });
      return;
    }
    const policy = String(workspaceStore.globalRules?.signupPolicy || "trial7");
    if (policy === "closed") {
      res.status(403).json({ error: tSrv(lang, "নতুন সেলফ-সাইনআপ বর্তমানে বন্ধ আছে।", "Self-signup is currently closed.") });
      return;
    }
    if (!isEmailVerificationConfigured()) {
      res.status(400).json({ emailNotConfigured: true, error: tSrv(lang, "সার্ভারে Gmail OTP পাঠানো চালু নেই।", "Gmail OTP sending is not configured on the server.") });
      return;
    }
    const now = Date.now();
    const recentIp = (signupOtpIpTracker.get(ipStatus.ip) || []).filter((t) => now - t < 15 * 60 * 1000);
    if (recentIp.length >= 6) {
      res.status(429).json({ error: tSrv(lang, "অতিরিক্ত কোড পাঠানোর চেষ্টা হয়েছে — ১৫ মিনিট পর আবার চেষ্টা করুন।", "Too many OTP requests — try again in 15 minutes.") });
      return;
    }
    const rawEmail = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const emailCheck = validateSignupEmailFormat(rawEmail, lang);
    if (!emailCheck.ok) {
      res.status(400).json({ error: emailCheck.error });
      return;
    }
    const mxOk = await hasRealMailServerMx(emailCheck.domain);
    if (!mxOk) {
      res.status(400).json({ error: tSrv(lang, "এই ইমেইল ডোমেইনের কোনো আসল মেইল সার্ভার নেই — আসল Gmail দিন।", "No real mail server found for this email domain — enter a real Gmail.") });
      return;
    }
    if (workspaceStore.accounts.some((a) => canonicalEmailKey(a.email) === emailCheck.canonical || a.email === emailCheck.email)) {
      res.status(409).json({ error: tSrv(lang, "এই ইমেইল দিয়ে আগেই অ্যাকাউন্ট খোলা আছে।", "An account with this email already exists.") });
      return;
    }
    workspaceStore.verificationChallenges = workspaceStore.verificationChallenges || {};
    const cKey = `signup:${emailCheck.canonical}`;
    const prev = workspaceStore.verificationChallenges[cKey];
    if (prev && now - prev.lastSentAt < 45000) {
      const waitSec = Math.ceil((45000 - (now - prev.lastSentAt)) / 1000);
      res.status(429).json({ error: tSrv(lang, `আবার কোড পাঠাতে ${waitSec} সেকেন্ড অপেক্ষা করুন।`, `Please wait ${waitSec}s before sending another code.`) });
      return;
    }
    recentIp.push(now);
    signupOtpIpTracker.set(ipStatus.ip, recentIp);
    const code = String(crypto.randomInt(100000, 1000000));
    workspaceStore.verificationChallenges[cKey] = {
      userId: "signup",
      channel: "email",
      target: emailCheck.email,
      codeHash: hashVerificationOtp("signup", "email", emailCheck.canonical, code),
      exp: now + 10 * 60 * 1000,
      attempts: 0,
      lastSentAt: now,
    };
    persistWorkspaceStore();
    const recipientName = typeof req.body?.name === "string" ? req.body.name.trim().slice(0, 80) : "";
    const sent = await dispatchEmailVerificationOtp(emailCheck.email, code, lang, recipientName);
    if (!sent.ok) {
      delete workspaceStore.verificationChallenges[cKey];
      persistWorkspaceStore();
      res.status(502).json({ error: sent.error || tSrv(lang, "Gmail-এ কোড পাঠানো যায়নি।", "Failed to send OTP email.") });
      return;
    }
    res.json({ ok: true, maskedTarget: maskEmailAddress(emailCheck.email) });
  });

  app.post("/api/auth/register", async (req, res) => {
    const lang = reqLang(req);
    const ipStatus = getActiveIpBlock(req);
    if (ipStatus.blocked) {
      res.status(429).json({ error: tSrv(lang, "নিরাপত্তার জন্য সাময়িক অপেক্ষা করুন।", "Temporarily blocked for security.") });
      return;
    }
    const policy = String(workspaceStore.globalRules?.signupPolicy || "trial7");
    if (policy === "closed") {
      res.status(403).json({ error: tSrv(lang, "নতুন সেলফ-সাইনআপ বর্তমানে বন্ধ আছে — অ্যাডমিনের সাথে যোগাযোগ করুন।", "New signups are currently closed — please contact Admin.") });
      return;
    }
    const name = typeof req.body?.name === "string" ? req.body.name.trim().slice(0, 80) : "";
    const username = typeof req.body?.username === "string" ? req.body.username.trim().toLowerCase().slice(0, 40) : "";
    const rawEmail = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase().slice(0, 100) : "";
    const rawPhone = typeof req.body?.phone === "string" ? req.body.phone.trim().slice(0, 30) : "";
    const phoneCountry = typeof req.body?.phoneCountry === "string" ? req.body.phoneCountry.trim().toUpperCase().slice(0, 4) : "BD";
    const emailOtp = typeof req.body?.emailOtp === "string" ? req.body.emailOtp.replace(/\s+/g, "") : "";
    const googleIdToken = typeof req.body?.googleIdToken === "string" ? req.body.googleIdToken.trim() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    const refInput = typeof req.body?.referralCode === "string" ? req.body.referralCode.trim().toUpperCase().slice(0, 24) : "";

    if (!name || !username || !rawEmail || !rawPhone || !password) {
      res.status(400).json({ error: tSrv(lang, "সবগুলো ঘর পূরণ করুন।", "Please fill in all fields.") });
      return;
    }
    if (isSuperAdminReservedUsername(username)) {
      res.status(400).json({ error: tSrv(lang, "এই ইউজারনেম সংরক্ষিত।", "This username is reserved.") });
      return;
    }

    let verifiedGoogleEmail: { email: string; canonical: string; uid: string } | null = null;
    if (googleIdToken) {
      const gRes = await verifyFirebaseGoogleIdToken(googleIdToken, lang);
      if (!gRes.ok) {
        res.status(400).json({ error: gRes.error || tSrv(lang, "Google Gmail ভেরিফিকেশন ব্যর্থ হয়েছে।", "Google email verification failed.") });
        return;
      }
      verifiedGoogleEmail = { email: gRes.email, canonical: gRes.canonical, uid: gRes.uid };
    }

    const emailCheck = verifiedGoogleEmail
      ? { ok: true, email: verifiedGoogleEmail.email, canonical: verifiedGoogleEmail.canonical, domain: verifiedGoogleEmail.email.split("@")[1] || "gmail.com" }
      : validateSignupEmailFormat(rawEmail, lang);
    if (!emailCheck.ok) {
      res.status(400).json({ error: emailCheck.error });
      return;
    }
    if (!verifiedGoogleEmail) {
      const mxOk = await hasRealMailServerMx(emailCheck.domain);
      if (!mxOk) {
        res.status(400).json({ error: tSrv(lang, "এই ইমেইল ডোমেইনের কোনো আসল মেইল সার্ভার নেই — আসল Gmail দিন।", "No real mail server found for this email domain — enter a real Gmail.") });
        return;
      }
    } else if (canonicalEmailKey(rawEmail) !== verifiedGoogleEmail.canonical) {
      res.status(400).json({ error: tSrv(lang, "Google-এ যাচাই করা Gmail আর ফর্মের ইমেইল এক হতে হবে।", "Verified Google email must match the signup email.") });
      return;
    }

    const phoneCheck = validateCountryPhoneNumber(rawPhone, phoneCountry, lang);
    if (!phoneCheck.ok) {
      res.status(400).json({ error: phoneCheck.error });
      return;
    }
    if (password.length < 6) {
      res.status(400).json({ error: tSrv(lang, "পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।", "Password must be at least 6 characters.") });
      return;
    }
    if (workspaceStore.accounts.some((a) => a.username === username || a.email === emailCheck.email || canonicalEmailKey(a.email) === emailCheck.canonical)) {
      res.status(409).json({ error: tSrv(lang, "ইউজারনেম বা ইমেইল আগেই আছে।", "Username or email already exists.") });
      return;
    }

    let signupEmailVerified = false;
    if (verifiedGoogleEmail) {
      signupEmailVerified = true;
    } else if (isEmailVerificationConfigured() && emailOtp) {
      const cKey = `signup:${emailCheck.canonical}`;
      const chal = workspaceStore.verificationChallenges?.[cKey];
      if (!chal || Date.now() > chal.exp) {
        if (workspaceStore.verificationChallenges && chal) {
          delete workspaceStore.verificationChallenges[cKey];
          persistWorkspaceStore();
        }
        res.status(400).json({ error: tSrv(lang, "Gmail কোডটির মেয়াদ শেষ বা পাঠানো হয়নি — আবার কোড পাঠান।", "Gmail OTP expired or not sent — please send a new code.") });
        return;
      }
      if (chal.attempts >= 5) {
        delete workspaceStore.verificationChallenges![cKey];
        persistWorkspaceStore();
        res.status(429).json({ error: tSrv(lang, "অনেকবার ভুল OTP দিয়েছেন — নতুন কোড পাঠান।", "Too many wrong OTP attempts — send a new code.") });
        return;
      }
      const expectedHash = hashVerificationOtp("signup", "email", emailCheck.canonical, emailOtp);
      if (!/^\d{6}$/.test(emailOtp) || !timingSafeStrEqual(expectedHash, chal.codeHash)) {
        chal.attempts += 1;
        persistWorkspaceStore();
        res.status(400).json({ error: tSrv(lang, "৬ সংখ্যার Gmail OTP কোডটি সঠিক নয়।", "Invalid 6-digit Gmail OTP code.") });
        return;
      }
      delete workspaceStore.verificationChallenges![cKey];
      signupEmailVerified = true;
    } else if (isEmailVerificationConfigured() || Boolean(workspaceStore.globalRules?.requireVerifiedSignupEmail)) {
      res.status(400).json({
        error: isEmailVerificationConfigured()
          ? tSrv(lang, "আসল Gmail যাচাই করা আবশ্যক! 'Google দিয়ে Gmail যাচাই করুন' চাপুন অথবা ৬ সংখ্যার Gmail OTP কোড দিন।", "Real Gmail verification is required! Verify via Google or enter your 6-digit Gmail OTP.")
          : tSrv(lang, "ফেক Gmail রোধে 'Google দিয়ে আসল Gmail যাচাই করুন' বাটনে চাপ দিয়ে আপনার আসল Gmail ভেরিফাই করুন — যাচাই ছাড়া অ্যাকাউন্ট খোলা যাবে না।", "To block fake Gmail accounts, click 'Verify Gmail with Google' first — signup requires verified email ownership."),
      });
      return;
    }

    const email = emailCheck.email;
    const phone = phoneCheck.e164;

    const trialDays = Math.max(1, Math.min(90, Number(workspaceStore.subscriptionConfig?.trialDays) || 7));
    let plan = "Trial";
    let expiryDate = addDaysUtc(todayUtcStr(), trialDays);
    let status = "active";
    if (policy === "open") {
      plan = "Lifetime";
      expiryDate = "";
    } else if (policy === "pending") {
      status = "pending";
    }

    const matchedAccReferrer = refInput
      ? workspaceStore.accounts.find((a) => String(a.referralCode || "").toUpperCase() === refInput && a.status !== "suspended")
      : undefined;
    const referrer = matchedAccReferrer || (refInput === "ADMIN"
      ? {
          id: "legacy-super-admin",
          username: getSuperAdminUsername(),
          name: String(workspaceStore.adminProfile?.name || "Super Admin"),
          referralCode: "ADMIN",
        }
      : undefined);

    const userNumber = workspaceStore.nextUserId++;
    const newAcc: ServerAccount = {
      id: `u_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      userNumber,
      name,
      username,
      email,
      phone,
      passwordHash: hashServerPass(password),
      role: "user",
      plan,
      expiryDate,
      subscriptionBypass: false,
      status,
      lastLogin: status === "pending" ? "Pending Approval" : fmtSrvTime("en"),
      loginCount: status === "pending" ? 0 : 1,
      updatedAt: Date.now(),
      emailVerified: signupEmailVerified,
      emailVerifiedAt: signupEmailVerified ? Date.now() : 0,
      referralCode: generateReferralCode(userNumber, username),
      referredByAccountId: referrer?.id,
      referredByCode: referrer?.referralCode,
      referralRewarded: false,
      isNewAccount: true,
    };
    workspaceStore.accounts.push(newAcc);
    if (referrer) {
      if (!Array.isArray(workspaceStore.saasReferrals)) workspaceStore.saasReferrals = [];
      workspaceStore.saasReferrals.unshift({
        id: `sref_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
        referrerId: referrer.id,
        referrerUsername: referrer.username,
        referrerName: referrer.name,
        referredId: newAcc.id,
        referredUsername: newAcc.username,
        referredName: newAcc.name,
        code: referrer.referralCode || refInput,
        bonusDays: 0,
        status: "pending",
        createdAt: Date.now(),
        time: fmtSrvTime("en"),
      });
      workspaceStore.saasReferrals = workspaceStore.saasReferrals.slice(0, 400);
    }
    persistWorkspaceStore();
    notifySuperAdminsNewSignup(newAcc, status === "pending", policy);
    void sendPushToTargets(
      { superAdmins: true, excludeUsernames: [newAcc.username] },
      {
        title: status === "pending" ? "⏳ নতুন অ্যাকাউন্ট অনুমোদন বাকি" : "🆕 নতুন অ্যাকাউন্ট তৈরি হয়েছে",
        body: `${newAcc.name} (@${newAcc.username}) · ${plan}`,
        tag: `signup-${newAcc.id}`,
      }
    );
    broadcastCommunity();
    broadcastTeamEventToSuperAdmins({
      type: "new_user_signup",
      account: sanitizeAccountForClient(newAcc),
      pending: status === "pending",
      signupPolicy: policy,
    });
    void sendNewSignupAdminEmailAlert(newAcc, status === "pending").catch(() => {});

    if (status === "pending") {
      res.json({ ok: true, pending: true, account: sanitizeAccountForClient(newAcc), subscriptionConfig: workspaceStore.subscriptionConfig });
      return;
    }
    clearRememberCookie(req, res);
    const token = signAuthToken({ id: newAcc.id, username: newAcc.username, role: newAcc.role, name: newAcc.name });
    res.json({ ok: true, token, account: sanitizeAccountForClient(newAcc), subscriptionConfig: workspaceStore.subscriptionConfig });
  });

  app.post("/api/auth/change-password", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "অনুমতি নেই। অনুগ্রহ করে পুনরায় লগইন করুন।", "Unauthorized. Please log in again.") });
      return;
    }
    const activeCheck = verifyActiveServerAccount(claims, lang);
    if (!activeCheck.ok) {
      res.status(activeCheck.status).json(activeCheck);
      return;
    }
    const oldPass = typeof req.body?.oldPassword === "string" ? req.body.oldPassword : "";
    const newPass = typeof req.body?.newPassword === "string" ? req.body.newPassword : "";
    if (newPass.length < 6) {
      res.status(400).json({ error: tSrv(lang, "নতুন পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।", "New password must be at least 6 characters.") });
      return;
    }
    if (claims.id === "legacy-super-admin") {
      const passCheck = verifySuperAdminPassword(oldPass);
      if (!passCheck.valid) {
        res.status(401).json({ error: tSrv(lang, "বর্তমান পাসওয়ার্ড সঠিক নয়।", "Current password is incorrect.") });
        return;
      }
      workspaceStore.adminPassHash = hashServerPass(newPass);
      workspaceStore.adminPassEnvDigest = getEnvAdminDigest();
      const curRaw = parseCookieHeader(req, REMEMBER_COOKIE_NAME);
      const curRec = curRaw ? (workspaceStore.rememberSessions || []).find((s) => s.tokenHash === hashRememberToken(curRaw)) : undefined;
      revokeUserRememberSessions({ userId: "legacy-super-admin" });
      if (curRec) issueRememberCookie(req, res, buildSuperAdminAccountPayload(), curRec.rememberMe);
      persistWorkspaceStore();
      res.json({ ok: true });
      return;
    }
    const acc = workspaceStore.accounts.find((a) => a.id === claims.id);
    if (!acc || !verifyServerPass(oldPass, acc.passwordHash)) {
      res.status(401).json({ error: tSrv(lang, "বর্তমান পাসওয়ার্ড সঠিক নয়।", "Current password is incorrect.") });
      return;
    }
    acc.passwordHash = hashServerPass(newPass);
    acc.updatedAt = Date.now();
    const curRaw = parseCookieHeader(req, REMEMBER_COOKIE_NAME);
    const curRec = curRaw ? (workspaceStore.rememberSessions || []).find((s) => s.tokenHash === hashRememberToken(curRaw)) : undefined;
    revokeUserRememberSessions({ userId: acc.id });
    if (curRec) {
      issueRememberCookie(req, res, acc, curRec.rememberMe);
    }
    persistWorkspaceStore();
    res.json({ ok: true });
  });

  app.post("/api/auth/change-username", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "অনুমতি নেই। অনুগ্রহ করে পুনরায় লগইন করুন।", "Unauthorized. Please log in again.") });
      return;
    }
    const activeCheck = verifyActiveServerAccount(claims, lang);
    if (!activeCheck.ok) {
      res.status(activeCheck.status).json(activeCheck);
      return;
    }
    const currentPassword = typeof req.body?.currentPassword === "string" ? req.body.currentPassword : "";
    const newUsername = typeof req.body?.newUsername === "string" ? req.body.newUsername.trim().toLowerCase() : "";
    if (!currentPassword) {
      res.status(400).json({ error: tSrv(lang, "বর্তমান পাসওয়ার্ড দিন।", "Enter your current password.") });
      return;
    }
    if (claims.id === "legacy-super-admin") {
      if (!/^[a-z0-9._-]{3,40}$/.test(newUsername)) {
        res.status(400).json({ error: tSrv(lang, "সঠিক নতুন ইউজারনেম দিন (কমপক্ষে ৩ অক্ষর, শুধু ইংরেজি অক্ষর/সংখ্যা/._-)।", "Enter a valid username (min 3 chars: a-z, 0-9, ._-).") });
        return;
      }
      const passCheck = verifySuperAdminPassword(currentPassword);
      if (!passCheck.valid) {
        res.status(401).json({ error: tSrv(lang, "বর্তমান পাসওয়ার্ড সঠিক নয়!", "Current password is incorrect!") });
        return;
      }
      if (workspaceStore.accounts.some((a) => a.username === newUsername)) {
        res.status(409).json({ error: tSrv(lang, "এই ইউজারনেম আগেই নেওয়া হয়েছে!", "This username is already taken!") });
        return;
      }
      const oldSuperAdminUsername = getSuperAdminUsername();
      workspaceStore.adminUsername = newUsername;
      httpActiveSessions.delete(oldSuperAdminUsername);
      const verifiedSet = new Set(
        (communityStore.moderation.verifiedUsers || ["admin"])
          .map((u) => String(u || "").trim().toLowerCase())
          .filter((u) => Boolean(u) && (u !== oldSuperAdminUsername || u === "admin"))
      );
      verifiedSet.add("admin");
      verifiedSet.add(newUsername);
      communityStore.moderation.verifiedUsers = Array.from(verifiedSet);
      (workspaceStore.rememberSessions || []).forEach((s) => {
        if (s.userId === "legacy-super-admin") s.username = newUsername;
      });
      const updatedAccount = buildSuperAdminAccountPayload();
      const curRaw = parseCookieHeader(req, REMEMBER_COOKIE_NAME);
      const curHash = curRaw ? hashRememberToken(curRaw) : "";
      const curRec = curHash ? (workspaceStore.rememberSessions || []).find((s) => s.tokenHash === curHash) : undefined;
      if (curRec) {
        workspaceStore.rememberSessions = (workspaceStore.rememberSessions || []).filter((s) => s.tokenHash !== curHash);
        issueRememberCookie(req, res, updatedAccount, curRec.rememberMe);
      }
      persistWorkspaceStore();
      persistCommunityStore();
      broadcastCommunity();
      const token = signAuthToken({
        id: updatedAccount.id,
        username: updatedAccount.username,
        role: updatedAccount.role,
        name: updatedAccount.name,
      });
      recordActiveHttpSession(req, { id: updatedAccount.id, username: updatedAccount.username, role: updatedAccount.role, name: updatedAccount.name, iat: Date.now(), exp: Date.now() + 7 * 24 * 60 * 60 * 1000 });
      res.json({ ok: true, token, account: updatedAccount });
      return;
    }
    if (!/^[a-z0-9._-]{3,40}$/.test(newUsername) || isSuperAdminReservedUsername(newUsername)) {
      res.status(400).json({ error: tSrv(lang, "সঠিক নতুন ইউজারনেম দিন (কমপক্ষে ৩ অক্ষর, শুধু ইংরেজি অক্ষর/সংখ্যা/._-, এবং সংরক্ষিত নাম নয়)।", "Enter a valid username (min 3 chars: a-z, 0-9, ._-; reserved names not allowed).") });
      return;
    }
    const acc = workspaceStore.accounts.find((a) => a.id === claims.id);
    if (!acc || !verifyServerPass(currentPassword, acc.passwordHash)) {
      res.status(401).json({ error: tSrv(lang, "বর্তমান পাসওয়ার্ড সঠিক নয়!", "Current password is incorrect!") });
      return;
    }
    if (workspaceStore.accounts.some((a) => a.id !== acc.id && a.username === newUsername)) {
      res.status(409).json({ error: tSrv(lang, "এই ইউজারনেম আগেই নেওয়া হয়েছে!", "This username is already taken!") });
      return;
    }
    const oldAccUsername = String(acc.username || "").trim().toLowerCase();
    acc.username = newUsername;
    acc.updatedAt = Date.now();
    httpActiveSessions.delete(oldAccUsername);
    let verifiedChanged = false;
    const curVerified = Array.isArray(communityStore.moderation.verifiedUsers) ? communityStore.moderation.verifiedUsers : [];
    if (oldAccUsername && curVerified.some((u) => String(u || "").trim().toLowerCase() === oldAccUsername)) {
      communityStore.moderation.verifiedUsers = Array.from(new Set(
        curVerified.map((u) => (String(u || "").trim().toLowerCase() === oldAccUsername ? newUsername : String(u || "").trim().toLowerCase())).filter(Boolean)
      ));
      verifiedChanged = true;
    }
    (workspaceStore.rememberSessions || []).forEach((s) => {
      if (s.userId === acc.id) s.username = newUsername;
    });
    persistWorkspaceStore();
    if (verifiedChanged) {
      persistCommunityStore();
      broadcastCommunity();
    }
    const nextClaims = { id: acc.id, username: acc.username, role: acc.role, name: acc.name };
    const token = signAuthToken(nextClaims);
    recordActiveHttpSession(req, { ...nextClaims, iat: Date.now(), exp: Date.now() + 7 * 24 * 60 * 60 * 1000 });
    res.json({ ok: true, token, account: sanitizeAccountForClient(acc) });
  });

  app.get("/api/workspace", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "সেশন অনুমোদিত নয়।", "Session unauthorized.") });
      return;
    }
    const activeCheck = verifyActiveServerAccount(claims, lang);
    if (!activeCheck.ok) {
      res.status(activeCheck.status).json({
        error: activeCheck.error,
        forceLogout: true,
        subscriptionExpired: Boolean(activeCheck.subscriptionExpired),
        account: activeCheck.account,
        subscriptionConfig: workspaceStore.subscriptionConfig,
      });
      return;
    }
    recordActiveHttpSession(req, claims);
    const wKey = workspaceKeyForClaims(claims);
    const selfAcc = activeCheck.acc;
    const isSuper = claims.role === "super_admin" || claims.id === "legacy-super-admin";
    const isMasterAdmin = Boolean(selfAcc && !selfAcc.ownerAccountId && selfAcc.role === "admin");
    const rootTenantId = selfAcc ? (selfAcc.ownerAccountId || selfAcc.id) : "";
    const isTenantManager = Boolean(selfAcc && !isMasterAdmin && (selfAcc.role === "user" || (selfAcc.ownerAccountId && selfAcc.role === "admin")));
    const visibleAccounts = isSuper
      ? workspaceStore.accounts.map(sanitizeAccountForClient)
      : (isMasterAdmin
        ? workspaceStore.accounts.filter((a) => !a.ownerAccountId && (a.role === "admin" || a.role === "staff")).map(sanitizeAccountForClient)
        : (isTenantManager && rootTenantId
          ? workspaceStore.accounts.filter((a) => a.id === rootTenantId || a.ownerAccountId === rootTenantId).map(sanitizeAccountForClient)
          : []));
    const saCond = workspaceStore.superAdminMeta?.conditions && typeof workspaceStore.superAdminMeta.conditions === "object"
      ? (workspaceStore.superAdminMeta.conditions as Record<string, unknown>)
      : {};
    const wsObj = workspaceStore.workspaces[wKey] as Record<string, unknown> | undefined;
    const wsAgency = wsObj?.agency && typeof wsObj.agency === "object" ? (wsObj.agency as Record<string, unknown>) : null;
    if (selfAcc && !selfAcc.ownerAccountId && selfAcc.role === "user" && !selfAcc.deleteSecretPin && wsAgency && typeof wsAgency.deleteSecretPin === "string" && wsAgency.deleteSecretPin.trim()) {
      selfAcc.deleteSecretPin = wsAgency.deleteSecretPin.trim();
      if (wsAgency.requireDeletePin !== undefined) selfAcc.requireDeletePin = Boolean(wsAgency.requireDeletePin);
      persistWorkspaceStore();
    }
    const selfDeleteSecret = isSuper
      ? {
          pin: String(saCond.masterPin || "").trim(),
          enabled: saCond.requireDeletePin !== false,
          scope: "superadmin",
        }
      : {
          pin: String(selfAcc?.deleteSecretPin || "").trim(),
          enabled: selfAcc?.requireDeletePin !== false,
          scope: "user",
        };
    res.json({
      ok: true,
      workspaceKey: wKey,
      db: workspaceStore.workspaces[wKey] || null,
      superAdminMeta: isSuper ? workspaceStore.superAdminMeta : (isMasterAdmin ? { globalNotice: workspaceStore.superAdminMeta?.globalNotice, globalNoticeType: workspaceStore.superAdminMeta?.globalNoticeType, globalNoticeSpeed: workspaceStore.superAdminMeta?.globalNoticeSpeed } : {}),
      globalRules: isSuper
        ? {
            ...stripSecretFieldsFromGlobalRules(workspaceStore.globalRules),
            adminSecretPassSet: Boolean(String(workspaceStore.globalRules?.adminSecretPass || process.env.ADMIN_SECRET_PASS || "").trim()),
          }
        : stripSecretFieldsFromGlobalRules(workspaceStore.globalRules),
      subscriptionConfig: workspaceStore.subscriptionConfig,
      subscriptionRequests: isSuper
        ? workspaceStore.subscriptionRequests
        : workspaceStore.subscriptionRequests.filter((r) => r.userId === (selfAcc?.ownerAccountId || claims.id)),
      selfAccount: isSuper ? buildSuperAdminAccountPayload() : (selfAcc ? sanitizeAccountForClient(selfAcc) : undefined),
      selfDeleteSecret,
      accounts: visibleAccounts,
      serverAdminProfile: isSuper ? { ...workspaceStore.adminProfile, username: getSuperAdminUsername() } : undefined,
      cloudSyncWarning: isSuper && cloudSyncState.enabled && cloudSyncState.lastError ? cloudSyncState.lastError : "",
    });
  });

  app.post("/api/account/delete-secret", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "সেশন অনুমোদিত নয়।", "Session unauthorized.") });
      return;
    }
    const activeCheck = verifyActiveServerAccount(claims, lang);
    if (!activeCheck.ok) {
      res.status(activeCheck.status).json({ error: activeCheck.error, forceLogout: true });
      return;
    }
    const clearPin = Boolean(req.body?.clearPin);
    const rawPin = typeof req.body?.pin === "string" ? req.body.pin.trim() : undefined;
    if (!clearPin && rawPin !== undefined && rawPin.length > 0 && rawPin.length < 4) {
      res.status(400).json({ error: tSrv(lang, "সিক্রেট পাসওয়ার্ড কমপক্ষে ৪ অক্ষরের হতে হবে।", "Secret password must be at least 4 characters.") });
      return;
    }
    if (rawPin && rawPin.length > 64) {
      res.status(400).json({ error: tSrv(lang, "সিক্রেট পাসওয়ার্ড সর্বোচ্চ ৬৪ অক্ষরের হতে পারবে।", "Secret password cannot exceed 64 characters.") });
      return;
    }
    const isSuper = claims.id === "legacy-super-admin" || claims.role === "super_admin";
    if (isSuper) {
      const meta = workspaceStore.superAdminMeta && typeof workspaceStore.superAdminMeta === "object"
        ? { ...workspaceStore.superAdminMeta }
        : {};
      const cond = meta.conditions && typeof meta.conditions === "object"
        ? { ...(meta.conditions as Record<string, unknown>) }
        : {};
      const prevPin = String(cond.masterPin || "").trim();
      const nextPin = clearPin ? "" : (rawPin !== undefined ? rawPin : prevPin);
      const nextEnabled = req.body?.enabled !== undefined ? Boolean(req.body.enabled) : (cond.requireDeletePin !== false);
      cond.masterPin = nextPin;
      cond.requireDeletePin = nextEnabled;
      meta.conditions = cond;
      workspaceStore.superAdminMeta = meta;
      persistWorkspaceStore();
      res.json({ ok: true, selfDeleteSecret: { pin: nextPin, enabled: nextEnabled, scope: "superadmin" } });
      return;
    }
    const acc = activeCheck.acc;
    if (!acc) {
      res.status(404).json({ error: tSrv(lang, "অ্যাকাউন্ট পাওয়া যায়নি।", "Account not found.") });
      return;
    }
    const prevPin = String(acc.deleteSecretPin || "").trim();
    const nextPin = clearPin ? "" : (rawPin !== undefined ? rawPin : prevPin);
    const nextEnabled = req.body?.enabled !== undefined ? Boolean(req.body.enabled) : (acc.requireDeletePin !== false);
    acc.deleteSecretPin = nextPin;
    acc.requireDeletePin = nextEnabled;
    acc.updatedAt = Date.now();
    persistWorkspaceStore();
    res.json({ ok: true, selfDeleteSecret: { pin: nextPin, enabled: nextEnabled, scope: "user" } });
  });

  app.post("/api/superadmin/login-secret", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims || (claims.id !== "legacy-super-admin" && claims.role !== "super_admin")) {
      res.status(403).json({ error: tSrv(lang, "শুধু সুপার অ্যাডমিন এটি পরিবর্তন করতে পারবেন।", "Only Super Admin can change this.") });
      return;
    }
    const clearSecret = Boolean(req.body?.clear);
    const rawSecret = typeof req.body?.secretPass === "string" ? req.body.secretPass.trim() : "";
    if (!clearSecret && !rawSecret) {
      res.status(400).json({ error: tSrv(lang, "কমপক্ষে ১ সংখ্যার বা অক্ষরের সিক্রেট পাসওয়ার্ড লিখুন।", "Enter at least 1 character or digit.") });
      return;
    }
    if (rawSecret.length > 64) {
      res.status(400).json({ error: tSrv(lang, "সিক্রেট পাসওয়ার্ড সর্বোচ্চ ৬৪ অক্ষরের হতে পারবে।", "Secret password cannot exceed 64 characters.") });
      return;
    }
    if (clearSecret) {
      delete workspaceStore.globalRules.adminSecretPass;
    } else {
      workspaceStore.globalRules.adminSecretPass = rawSecret;
    }
    persistWorkspaceStore();
    res.json({ ok: true, adminSecretPassSet: Boolean(!clearSecret && rawSecret) });
  });

  app.post("/api/workspace", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "সেশন অনুমোদিত নয়।", "Session unauthorized.") });
      return;
    }
    const activeCheck = verifyActiveServerAccount(claims, lang);
    if (!activeCheck.ok) {
      res.status(activeCheck.status).json({
        error: activeCheck.error,
        forceLogout: true,
        subscriptionExpired: Boolean(activeCheck.subscriptionExpired),
        account: activeCheck.account,
        subscriptionConfig: workspaceStore.subscriptionConfig,
      });
      return;
    }
    recordActiveHttpSession(req, claims);
    const wKey = workspaceKeyForClaims(claims);
    const incomingDb = req.body?.db;
    if (incomingDb && typeof incomingDb === "object") {
      const sanitizedDb = { ...(incomingDb as Record<string, unknown>) };
      if (sanitizedDb.agency && typeof sanitizedDb.agency === "object") {
        const cleanAg = { ...(sanitizedDb.agency as Record<string, unknown>) };
        delete cleanAg.deleteSecretPin;
        delete cleanAg.requireDeletePin;
        sanitizedDb.agency = cleanAg;
      }
      workspaceStore.workspaces[wKey] = {
        ...sanitizedDb,
        _serverUpdatedAt: Date.now(),
        _updatedBy: claims.username,
      };
      const incAg = (incomingDb as Record<string, unknown>).agency as Record<string, unknown> | undefined;
      if (incAg && typeof incAg === "object") {
        const agName = typeof incAg.name === "string" ? incAg.name.trim().slice(0, 90) : "";
        const agTagline = typeof incAg.tagline === "string" ? incAg.tagline.trim().slice(0, 140) : "";
        const agWebsite = sanitizeWebsiteUrl(incAg.website);
        const agLogoUrl = sanitizeProfileMediaUrl(incAg.logoUrl);
        const agCoverUrl = sanitizeProfileMediaUrl(incAg.coverUrl);
        if (claims.id === "legacy-super-admin" || claims.role === "super_admin") {
          workspaceStore.adminProfile = {
            ...workspaceStore.adminProfile,
            agencyName: agName,
            agencyTagline: agTagline,
            agencyWebsite: agWebsite,
            agencyLogoUrl: agLogoUrl,
            agencyCoverUrl: agCoverUrl,
          };
        } else {
          const selfAcc = activeCheck.acc;
          const ownerAcc = selfAcc?.ownerAccountId
            ? workspaceStore.accounts.find((a) => a.id === selfAcc.ownerAccountId)
            : selfAcc;
          if (ownerAcc && (!selfAcc?.ownerAccountId || selfAcc.role === "admin")) {
            ownerAcc.agencyName = agName;
            ownerAcc.agencyTagline = agTagline;
            ownerAcc.agencyWebsite = agWebsite;
            ownerAcc.agencyLogoUrl = agLogoUrl;
            ownerAcc.agencyCoverUrl = agCoverUrl;
            ownerAcc.updatedAt = Date.now();
          }
        }
      }
    }
    if (claims.role === "super_admin") {
      if (req.body?.globalRules && typeof req.body.globalRules === "object") {
        const incRules = { ...(req.body.globalRules as Record<string, unknown>) };
        const prevAdminSecret = String(workspaceStore.globalRules?.adminSecretPass || "").trim();
        let nextAdminSecret = prevAdminSecret;
        if (incRules.clearAdminSecretPass) {
          nextAdminSecret = "";
        } else if (typeof incRules.adminSecretPass === "string" && incRules.adminSecretPass.trim() !== "") {
          nextAdminSecret = incRules.adminSecretPass.trim();
        }
        delete incRules.clearAdminSecretPass;
        delete incRules.adminSecretPass;
        delete incRules.adminSecretPassSet;
        const cleaned = stripSecretFieldsFromGlobalRules({ ...workspaceStore.globalRules, ...incRules });
        if (nextAdminSecret) {
          cleaned.adminSecretPass = nextAdminSecret;
        }
        workspaceStore.globalRules = cleaned;
      }
      if (req.body?.superAdminMeta && typeof req.body.superAdminMeta === "object") {
        workspaceStore.superAdminMeta = { ...workspaceStore.superAdminMeta, ...req.body.superAdminMeta };
      }
    }
    persistWorkspaceStore();
    res.json({ ok: true, workspaceKey: wKey, savedAt: Date.now() });
  });

  function applyCouponToPrice(rawCode: unknown, basePrice: number, lang: AppLang = "bn"): { ok: true; code: string; type: "pct" | "flat"; value: number; originalPrice: number; discount: number; finalPrice: number } | { ok: false; error: string } {
    const code = String(rawCode || "").trim().toUpperCase();
    const orig = Math.max(0, Math.round(Number(basePrice || 0) * 100) / 100);
    if (!code) return { ok: true, code: "", type: "flat", value: 0, originalPrice: orig, discount: 0, finalPrice: orig };
    const c = (workspaceStore.coupons || []).find((x) => x.code.toUpperCase() === code);
    if (!c || !c.active) return { ok: false, error: tSrv(lang, "কুপন কোডটি সঠিক নয় বা নিষ্ক্রিয়।", "Invalid or inactive coupon code.") };
    if (c.expiryDate && c.expiryDate < todayUtcStr()) return { ok: false, error: tSrv(lang, `কুপন কোডের মেয়াদ (${c.expiryDate}) শেষ হয়েছে।`, `Coupon expired on ${c.expiryDate}.`) };
    if (c.maxUses > 0 && Number(c.usedCount || 0) >= c.maxUses) return { ok: false, error: tSrv(lang, "এই কুপনটির ব্যবহারের সীমা শেষ হয়েছে।", "This coupon has reached its usage limit.") };
    if (c.minPrice > 0 && orig < c.minPrice) return { ok: false, error: tSrv(lang, `এই কুপনের জন্য ন্যূনতম প্ল্যান মূল্য ৳${c.minPrice} হতে হবে।`, `Minimum plan price ৳${c.minPrice} required for this coupon.`) };
    const rawDisc = c.type === "pct" ? (orig * Math.min(100, Math.max(0, Number(c.value) || 0))) / 100 : Math.max(0, Number(c.value) || 0);
    const discount = Math.min(orig, Math.round(rawDisc * 100) / 100);
    const finalPrice = Math.max(0, Math.round((orig - discount) * 100) / 100);
    return { ok: true, code: c.code, type: c.type, value: c.value, originalPrice: orig, discount, finalPrice };
  }

  function activateSubscriptionForAccount(
    acc: ServerAccount | undefined,
    reqItem: SubscriptionRequest,
    decidedBy: string,
    adminNote = "",
    grantBypass = false
  ) {
    reqItem.status = "approved";
    reqItem.adminNote = adminNote;
    reqItem.decidedBy = decidedBy;
    reqItem.decidedAt = Date.now();
    reqItem.grantBypass = Boolean(grantBypass);
    if (reqItem.couponCode) {
      const cp = (workspaceStore.coupons || []).find((x) => x.code.toUpperCase() === String(reqItem.couponCode).toUpperCase());
      if (cp) cp.usedCount = Number(cp.usedCount || 0) + 1;
    }
    if (acc) {
      const planTitleMap: Record<SubscriptionPlanKey, string> = {
        daily: "Daily",
        weekly: "Weekly",
        monthly: "Monthly",
        yearly: "Yearly",
        lifetime: "Lifetime",
      };
      acc.status = "active";
      if (acc.role !== "super_admin" && acc.role !== "staff" && !acc.explicitAdminRole) {
        acc.role = "user";
      }
      acc.plan = planTitleMap[reqItem.planKey] || "Monthly";
      if (reqItem.planKey === "lifetime") {
        acc.expiryDate = "";
      } else {
        const base = acc.expiryDate && acc.expiryDate >= todayUtcStr() ? acc.expiryDate : todayUtcStr();
        acc.expiryDate = addDaysUtc(base, Math.max(1, Number(reqItem.days) || 30));
      }
      if (grantBypass) acc.subscriptionBypass = true;
      acc.updatedAt = Date.now();

      // Award SaaS referral bonus days once when referred user completes a paid plan
      const bonusDays = Math.max(0, Math.min(90, Number(workspaceStore.subscriptionConfig?.referralBonusDays ?? 7)));
      if (acc.referredByAccountId && !acc.referralRewarded && bonusDays > 0 && Number(reqItem.price) > 0) {
        const refAcc = acc.referredByAccountId === "legacy-super-admin"
          ? { id: "legacy-super-admin", username: getSuperAdminUsername(), name: String(workspaceStore.adminProfile?.name || "Super Admin"), role: "super_admin", status: "active", plan: "Lifetime", expiryDate: "", referralCode: "ADMIN" }
          : workspaceStore.accounts.find((a) => a.id === acc.referredByAccountId);
        if (refAcc && refAcc.status !== "suspended") {
          if (refAcc.role !== "super_admin" && (String(refAcc.plan || "").toLowerCase() !== "lifetime" || refAcc.expiryDate)) {
            const refBase = refAcc.expiryDate && refAcc.expiryDate >= todayUtcStr() ? refAcc.expiryDate : todayUtcStr();
            (refAcc as ServerAccount).expiryDate = addDaysUtc(refBase, bonusDays);
            (refAcc as ServerAccount).updatedAt = Date.now();
          }
          acc.referralRewarded = true;
          const refLog = (workspaceStore.saasReferrals || []).find((l) => l.referredId === acc.id && l.status === "pending");
          if (refLog) {
            refLog.status = "rewarded";
            refLog.bonusDays = bonusDays;
            refLog.triggerPlan = reqItem.planLabel;
            refLog.rewardedAt = Date.now();
          } else {
            if (!Array.isArray(workspaceStore.saasReferrals)) workspaceStore.saasReferrals = [];
            workspaceStore.saasReferrals.unshift({
              id: `sref_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
              referrerId: refAcc.id,
              referrerUsername: refAcc.username,
              referrerName: refAcc.name,
              referredId: acc.id,
              referredUsername: acc.username,
              referredName: acc.name,
              code: acc.referredByCode || refAcc.referralCode || "",
              bonusDays,
              status: "rewarded",
              triggerPlan: reqItem.planLabel,
              createdAt: Date.now(),
              rewardedAt: Date.now(),
              time: fmtSrvTime("en"),
            });
          }
          communityStore.notifications.unshift({
            id: `refn_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
            toUsername: refAcc.username.toLowerCase(),
            kind: "subscription_request",
            text: `🎁 Referral bonus! +${bonusDays} free days added for referring @${acc.username} (${reqItem.planLabel})`,
            fromName: "Referral Program",
            fromUsername: "system",
            read: false,
            ts: Date.now(),
            time: fmtSrvTime("en"),
          });
          communityStore.notifications = communityStore.notifications.slice(0, 200);
          persistCommunityStore();
        }
      }
    }
    let commChanged = false;
    communityStore.notifications.forEach((n) => {
      if (n.kind === "subscription_request" && n.postId === reqItem.id && !n.read) {
        n.read = true;
        commChanged = true;
      }
    });
    if (commChanged) persistCommunityStore();
  }

  function notifySuperAdminsSubscription(text: string, acc: ServerAccount, reqId: string, markRead = false) {
    const superTargets = new Set<string>(["admin", getSuperAdminUsername()]);
    workspaceStore.accounts.forEach((a) => {
      if (a.role === "super_admin" && a.username) superTargets.add(a.username.toLowerCase());
    });
    const tStr = fmtSrvTime("en");
    superTargets.forEach((toUser) => {
      if (toUser === acc.username.toLowerCase()) return;
      communityStore.notifications.unshift({
        id: `subn_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        toUsername: toUser,
        kind: "subscription_request",
        text: text.slice(0, 180),
        fromName: acc.name,
        fromUsername: acc.username,
        postId: reqId,
        read: markRead,
        ts: Date.now(),
        time: tStr,
      });
    });
    communityStore.notifications = communityStore.notifications.slice(0, 200);
    persistCommunityStore();
  }

  function notifySuperAdminsNewSignup(acc: ServerAccount, pending: boolean, signupPolicy: string) {
    const superTargets = new Set<string>(["admin", getSuperAdminUsername()]);
    workspaceStore.accounts.forEach((a) => {
      if (a.role === "super_admin" && a.username) superTargets.add(a.username.toLowerCase());
    });
    const tStr = fmtSrvTime("en");
    const planTag = acc.plan || "Trial";
    const text = pending
      ? `🆕 New account (Pending Approval): ${acc.name} (@${acc.username}) · ${acc.phone || acc.email}`
      : `🆕 New user registered: ${acc.name} (@${acc.username}) · ${planTag}${acc.emailVerified ? " · Verified Email" : ""}`;
    superTargets.forEach((toUser) => {
      if (toUser === acc.username.toLowerCase()) return;
      communityStore.notifications.unshift({
        id: `regn_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        toUsername: toUser,
        kind: "new_user_signup",
        text: text.slice(0, 180),
        fromName: acc.name,
        fromUsername: acc.username,
        postId: acc.id,
        meta: {
          pending,
          plan: planTag,
          email: acc.email,
          phone: acc.phone,
          emailVerified: Boolean(acc.emailVerified),
          referredByCode: acc.referredByCode || "",
          signupPolicy,
        },
        read: false,
        ts: Date.now(),
        time: tStr,
      });
    });
    communityStore.notifications = communityStore.notifications.slice(0, 200);
    persistCommunityStore();
  }

  async function sendNewSignupAdminEmailAlert(acc: ServerAccount, pending: boolean): Promise<void> {
    if (!isEmailVerificationConfigured()) return;
    const rawProfileEmail = String(workspaceStore.adminProfile?.email || "").trim().toLowerCase();
    const fallbackAlert = String(process.env.ADMIN_ALERT_EMAIL || process.env.GMAIL_USER || "").trim().toLowerCase();
    const targetEmail = rawProfileEmail && rawProfileEmail !== "admin@example.com"
      ? rawProfileEmail
      : fallbackAlert;
    if (!targetEmail || targetEmail === "admin@example.com" || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(targetEmail)) {
      return;
    }
    const escHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const appTitle = getAppBrandTitle("bn");
    const safeTitle = escHtml(appTitle);
    const statusLabel = pending ? "Pending Approval (অনুমোদন বাকি)" : `Active (${escHtml(acc.plan || "Trial")})`;
    const subject = pending
      ? `🆕 [Approval Needed] নতুন অ্যাকাউন্ট: ${acc.name} (@${acc.username}) — ${appTitle}`
      : `🆕 নতুন অ্যাকাউন্ট তৈরি হয়েছে: ${acc.name} (@${acc.username}) — ${appTitle}`;
    const textBody = [
      `${appTitle} — New User Registration Alert`,
      `Name: ${acc.name}`,
      `Username: @${acc.username}`,
      `Email: ${acc.email} (${acc.emailVerified ? "Verified" : "Unverified"})`,
      `Phone: ${acc.phone}`,
      `Status / Plan: ${pending ? "Pending Approval" : `Active - ${acc.plan || "Trial"}`}`,
      acc.expiryDate ? `Expiry: ${acc.expiryDate}` : "",
      acc.referredByCode ? `Referral Code Used: ${acc.referredByCode}` : "",
      `Time: ${fmtSrvTime("en")}`,
    ].filter(Boolean).join("\n");
    const html = `
      <div style="font-family:Segoe UI,Arial,sans-serif;max-width:520px;margin:0 auto;padding:20px;background:#f8fafc;border-radius:14px;border:1px solid #e2e8f0;color:#0f172a">
        <div style="font-size:13px;font-weight:700;color:#3157e8;margin-bottom:6px">${safeTitle} · Super Admin Alert</div>
        <h2 style="margin:0 0 12px;font-size:18px;color:#0f172a">${pending ? "⏳ নতুন অ্যাকাউন্ট অনুমোদনের অপেক্ষায়" : "🆕 নতুন ইউজার অ্যাকাউন্ট তৈরি হয়েছে"}</h2>
        <div style="background:#ffffff;border:1px solid #e2e8f0;border-radius:10px;padding:14px;font-size:13px;line-height:1.7">
          <div><strong>নাম / Name:</strong> ${escHtml(acc.name)}</div>
          <div><strong>ইউজারনেম / Username:</strong> @${escHtml(acc.username)}</div>
          <div><strong>ইমেইল / Email:</strong> ${escHtml(acc.email)} ${acc.emailVerified ? "✅ Verified" : ""}</div>
          <div><strong>মোবাইল / Phone:</strong> ${escHtml(acc.phone)}</div>
          <div><strong>প্ল্যান ও স্ট্যাটাস:</strong> ${statusLabel}${acc.expiryDate ? ` · মেয়াদ: ${escHtml(acc.expiryDate)}` : ""}</div>
          ${acc.referredByCode ? `<div><strong>রেফারেল কোড:</strong> ${escHtml(acc.referredByCode)}</div>` : ""}
        </div>
        <p style="margin:12px 0 0;font-size:12px;color:#64748b">অ্যাডমিন প্যানেলের "ইউজার ও প্ল্যান" ট্যাব থেকে অ্যাকাউন্টটি দেখতে ও পরিচালনা করতে পারবেন।</p>
      </div>
    `;
    await sendServerEmail({
      toEmail: targetEmail,
      subject,
      textBody,
      html,
      lang: "bn",
    });
  }

  async function sendAccountModerationEmail(opts: {
    toEmail: string;
    name: string;
    username: string;
    action: "suspend" | "delete" | "activate";
    reason: string;
    lang?: AppLang;
  }): Promise<{ sent: boolean; skipped?: boolean; error?: string }> {
    const email = String(opts.toEmail || "").trim().toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      return { sent: false, skipped: true, error: "no_email" };
    }
    if (!isEmailVerificationConfigured()) {
      return { sent: false, skipped: true, error: "email_not_configured" };
    }
    const lang: AppLang = opts.lang || "bn";
    const escHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const appTitle = getAppBrandTitle(lang);
    const safeTitle = escHtml(appTitle);
    const safeName = escHtml(String(opts.name || opts.username || "User").trim());
    const safeUser = escHtml(String(opts.username || "").trim());
    const cleanReason = String(opts.reason || "").trim().slice(0, 600);
    const safeReason = escHtml(cleanReason).replace(/\n/g, "<br>");
    const supportWa = String(process.env.ADMIN_WHATSAPP || workspaceStore.adminProfile?.phone || "").trim();
    const rawSupEmail = String(workspaceStore.adminProfile?.email || "").trim();
    const supportEmail = rawSupEmail && rawSupEmail !== "admin@example.com"
      ? rawSupEmail
      : String(process.env.ADMIN_ALERT_EMAIL || process.env.GMAIL_USER || "").trim();

    let headingBn = "";
    let headingEn = "";
    let accent = "#ef4444";
    let introBn = "";
    let introEn = "";
    let subject = "";

    if (opts.action === "delete") {
      accent = "#dc2626";
      headingBn = "🗑️ আপনার অ্যাকাউন্ট স্থায়ীভাবে ডিলিট করা হয়েছে";
      headingEn = "Your Account Has Been Permanently Deleted";
      introBn = `আপনার ${appTitle} অ্যাকাউন্টটি অ্যাডমিন কর্তৃক স্থায়ীভাবে মুছে ফেলা হয়েছে।`;
      introEn = `Your ${appTitle} account has been permanently removed by an administrator.`;
      subject = lang === "en"
        ? `Account Deleted — ${appTitle}`
        : `অ্যাকাউন্ট ডিলিট নোটিশ — ${appTitle}`;
    } else if (opts.action === "activate") {
      accent = "#059669";
      headingBn = "✅ আপনার অ্যাকাউন্ট পুনরায় চালু হয়েছে";
      headingEn = "Your Account Has Been Reactivated";
      introBn = `সুখবর! আপনার ${appTitle} অ্যাকাউন্টটি পুনরায় সক্রিয় (Active) করা হয়েছে। এখন আপনি স্বাভাবিকভাবে লগইন করতে পারবেন।`;
      introEn = `Good news! Your ${appTitle} account has been reactivated. You can now log in normally.`;
      subject = lang === "en"
        ? `Account Reactivated — ${appTitle}`
        : `অ্যাকাউন্ট পুনরায় চালু হয়েছে — ${appTitle}`;
    } else {
      accent = "#d97706";
      headingBn = "⛔ আপনার অ্যাকাউন্ট ব্লক (সাসপেন্ড) করা হয়েছে";
      headingEn = "Your Account Has Been Suspended";
      introBn = `আপনার ${appTitle} অ্যাকাউন্টটি অ্যাডমিন কর্তৃক সাময়িকভাবে ব্লক / সাসপেন্ড করা হয়েছে।`;
      introEn = `Your ${appTitle} account has been temporarily suspended by an administrator.`;
      subject = lang === "en"
        ? `Account Suspended — ${appTitle}`
        : `অ্যাকাউন্ট ব্লক / সাসপেন্ড নোটিশ — ${appTitle}`;
    }

    const contactPartsText = [
      supportWa ? `WhatsApp / Phone: ${supportWa}` : "",
      supportEmail ? `Support Email: ${supportEmail}` : "",
    ].filter(Boolean);
    const contactHtml = contactPartsText.length
      ? `<div style="margin-top:12px;padding:10px 12px;background:#f1f5f9;border-radius:8px;font-size:12.5px;color:#334155"><strong>${lang === "en" ? "Need help or think this was a mistake?" : "কোনো প্রশ্ন থাকলে বা এটি ভুল মনে হলে যোগাযোগ করুন:"}</strong><br>${contactPartsText.map(escHtml).join("<br>")}</div>`
      : "";

    const reasonBlockText = cleanReason
      ? `${lang === "en" ? "Reason" : "কারণ"}: ${cleanReason}`
      : "";
    const textBody = [
      `${appTitle}`,
      lang === "en" ? headingEn : headingBn,
      `Name: ${opts.name || opts.username} (@${opts.username})`,
      lang === "en" ? introEn : introBn,
      reasonBlockText,
      `Time: ${fmtSrvTime(lang)}`,
      ...contactPartsText,
    ].filter(Boolean).join("\n");

    const html = `
      <div style="font-family:Segoe UI,Arial,sans-serif;max-width:540px;margin:0 auto;padding:20px;background:#f8fafc;border-radius:14px;border:1px solid #e2e8f0;color:#0f172a">
        <div style="font-size:12.5px;font-weight:700;color:${accent};margin-bottom:6px">${safeTitle} · Account Notice</div>
        <h2 style="margin:0 0 10px;font-size:18px;color:#0f172a">${lang === "en" ? headingEn : headingBn}</h2>
        <p style="margin:0 0 12px;font-size:13.5px;line-height:1.6;color:#334155">${lang === "en" ? "Hello" : "প্রিয়"} <strong>${safeName}</strong>${safeUser ? ` (@${safeUser})` : ""},<br>${escHtml(lang === "en" ? introEn : introBn)}</p>
        ${cleanReason ? `<div style="background:#ffffff;border-left:4px solid ${accent};border-top:1px solid #e2e8f0;border-right:1px solid #e2e8f0;border-bottom:1px solid #e2e8f0;border-radius:8px;padding:12px 14px;font-size:13px;line-height:1.6"><strong>${lang === "en" ? "Reason:" : "কারণ:"}</strong><br>${safeReason}</div>` : ""}
        <div style="margin-top:10px;font-size:11.5px;color:#64748b">${lang === "en" ? "Date & Time:" : "তারিখ ও সময়:"} ${escHtml(fmtSrvTime(lang))}</div>
        ${contactHtml}
      </div>
    `;

    const res = await sendServerEmail({ toEmail: email, subject, textBody, html, lang });
    return res.ok ? { sent: true } : { sent: false, error: res.error || "send_failed" };
  }

  function tryAutoActivateFromVerifiedPayment(whItem: WebhookPaymentItem, explicitHints?: { username?: string; userId?: string; planKey?: string; subscriptionRequestId?: string }): { matched: boolean; request?: SubscriptionRequest; account?: ServerAccount } {
    if (workspaceStore.subscriptionConfig.autoActivateOnPaid === false) return { matched: false };
    if (whItem.status !== "verified" || !(whItem.amount > 0)) return { matched: false };

    const txLower = String(whItem.trxId || "").trim().toLowerCase();
    const whPhone10 = normalizePhone11(whItem.senderPhone || "");
    const reqById = explicitHints?.subscriptionRequestId
      ? workspaceStore.subscriptionRequests.find((r) => r.id === explicitHints.subscriptionRequestId && r.status === "pending")
      : undefined;
    const reqByTrx = txLower.length >= 4
      ? workspaceStore.subscriptionRequests.find((r) => r.status === "pending" && String(r.trxId || "").trim().toLowerCase() === txLower)
      : undefined;
    const phoneCandidates = whPhone10
      ? workspaceStore.subscriptionRequests.filter(
          (r) =>
            r.status === "pending" &&
            r.method !== "Permission Request" &&
            Number(whItem.amount) >= Number(r.price) &&
            (!String(r.trxId || "").trim() || String(r.trxId).trim().toLowerCase() === txLower) &&
            (normalizePhone11(r.senderPhone) === whPhone10 || normalizePhone11(r.phone) === whPhone10)
        )
      : [];
    const reqByPhone = phoneCandidates.length === 1 ? phoneCandidates[0] : undefined;

    const matchedReq = reqById || reqByTrx || reqByPhone;
    if (matchedReq && Number(whItem.amount) >= Number(matchedReq.price)) {
      const acc = workspaceStore.accounts.find((a) => a.id === matchedReq.userId);
      if (!acc || acc.status === "suspended") return { matched: false };
      whItem.status = "claimed";
      whItem.claimedAt = Date.now();
      whItem.claimedBy = acc.username;
      if (!matchedReq.trxId) matchedReq.trxId = whItem.trxId;
      activateSubscriptionForAccount(acc, matchedReq, "auto_payment_gateway", `Auto Payment Verified (${whItem.method} · ${whItem.trxId})`);
      persistWorkspaceStore();
      notifySuperAdminsSubscription(`⚡ Auto-activated plan: ${acc.name} (@${acc.username}) — ${matchedReq.planLabel} (৳${whItem.amount} · ${whItem.trxId})`, acc, matchedReq.id, true);
      broadcastCommunity();
      broadcastTeamEvent({
        type: "subscription_auto_activated",
        userId: acc.id,
        username: acc.username,
        account: sanitizeAccountForClient(acc),
        request: matchedReq,
        subscriptionRequests: workspaceStore.subscriptionRequests,
      });
      broadcastTeamEvent({
        type: "subscription_updated",
        request: matchedReq,
        subscriptionRequests: workspaceStore.subscriptionRequests,
      });
      return { matched: true, request: matchedReq, account: acc };
    }

    // Optional direct webhook purchase when caller explicitly passes planKey + userId/username
    const hintPlan = String(explicitHints?.planKey || "").trim().toLowerCase() as SubscriptionPlanKey;
    if (SUB_PLAN_KEYS.includes(hintPlan)) {
      const pCfg = workspaceStore.subscriptionConfig.plans[hintPlan];
      if (pCfg && pCfg.enabled !== false && Number(whItem.amount) >= Number(pCfg.price)) {
        const hintUser = String(explicitHints?.username || "").trim().toLowerCase();
        const hintUid = String(explicitHints?.userId || "").trim();
        const acc = workspaceStore.accounts.find((a) => (hintUid && a.id === hintUid) || (hintUser && a.username === hintUser));
        if (acc && acc.status !== "suspended" && acc.role !== "super_admin") {
          const directReq: SubscriptionRequest = {
            id: `sub_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
            userId: acc.id,
            userNumber: acc.userNumber,
            name: acc.name,
            username: acc.username,
            phone: acc.phone,
            email: acc.email,
            planKey: hintPlan,
            planLabel: pCfg.label,
            days: pCfg.days,
            price: pCfg.price,
            method: whItem.method || "Gateway",
            trxId: whItem.trxId,
            senderPhone: whItem.senderPhone || acc.phone,
            note: "Direct Verified Gateway Purchase",
            status: "approved",
            createdAt: Date.now(),
            time: fmtSrvTime("en"),
          };
          workspaceStore.subscriptionRequests.unshift(directReq);
          workspaceStore.subscriptionRequests = workspaceStore.subscriptionRequests.slice(0, 250);
          whItem.status = "claimed";
          whItem.claimedAt = Date.now();
          whItem.claimedBy = acc.username;
          activateSubscriptionForAccount(acc, directReq, "auto_payment_gateway", `Auto Payment Verified (${whItem.method} · ${whItem.trxId})`);
          persistWorkspaceStore();
          notifySuperAdminsSubscription(`⚡ Auto-activated plan: ${acc.name} (@${acc.username}) — ${pCfg.label} (৳${whItem.amount} · ${whItem.trxId})`, acc, directReq.id, true);
          broadcastCommunity();
          broadcastTeamEvent({
            type: "subscription_auto_activated",
            userId: acc.id,
            username: acc.username,
            account: sanitizeAccountForClient(acc),
            request: directReq,
            subscriptionRequests: workspaceStore.subscriptionRequests,
          });
          broadcastTeamEvent({
            type: "subscription_updated",
            request: directReq,
            subscriptionRequests: workspaceStore.subscriptionRequests,
          });
          return { matched: true, request: directReq, account: acc };
        }
      }
    }
    return { matched: false };
  }

  app.get("/api/subscription/config", (_req, res) => {
    res.json({
      ok: true,
      subscriptionConfig: workspaceStore.subscriptionConfig,
      gatewayConfigured: isSslCommerzConfigured(),
      autoActivateOnPaid: workspaceStore.subscriptionConfig.autoActivateOnPaid !== false,
    });
  });

  app.post("/api/subscription/config", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: tSrv(lang, "শুধু সুপার অ্যাডমিন সাবস্ক্রিপশন প্ল্যান ও প্রাইস নির্ধারণ করতে পারবেন।", "Only Super Admin can configure subscription plans and pricing.") });
      return;
    }
    const incoming = req.body?.subscriptionConfig && typeof req.body.subscriptionConfig === "object"
      ? (req.body.subscriptionConfig as Partial<SubscriptionConfig>)
      : (req.body as Partial<SubscriptionConfig>);
    workspaceStore.subscriptionConfig = normalizeSubscriptionConfig({
      ...workspaceStore.subscriptionConfig,
      ...(incoming || {}),
      plans: {
        ...workspaceStore.subscriptionConfig.plans,
        ...(incoming?.plans && typeof incoming.plans === "object" ? incoming.plans : {}),
      },
    });
    persistWorkspaceStore();
    res.json({
      ok: true,
      subscriptionConfig: workspaceStore.subscriptionConfig,
      gatewayConfigured: isSslCommerzConfigured(),
    });
  });

  app.get("/api/subscription/gateway-info", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: tSrv(lang, "শুধু সুপার অ্যাডমিন পেমেন্ট গেটওয়ে তথ্য দেখতে পারবেন।", "Only Super Admin can view payment gateway info.") });
      return;
    }
    res.json({
      ok: true,
      sslcommerzConfigured: isSslCommerzConfigured(),
      sslcommerzLive: process.env.SSLCOMMERZ_IS_LIVE === "true",
      webhookSecretEnvOverride: Boolean(String(process.env.PAYMENT_WEBHOOK_SECRET || "").trim()),
      webhookSecret: getActiveWebhookSecret(),
      autoActivateOnPaid: workspaceStore.subscriptionConfig.autoActivateOnPaid !== false,
    });
  });

  app.post("/api/subscription/gateway-rotate-secret", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: tSrv(lang, "শুধু সুপার অ্যাডমিন ওয়েবহুক সিক্রেট পরিবর্তন করতে পারবেন।", "Only Super Admin can rotate the webhook secret.") });
      return;
    }
    if (String(process.env.PAYMENT_WEBHOOK_SECRET || "").trim()) {
      res.status(400).json({ error: tSrv(lang, "ওয়েবহুক সিক্রেট সিস্টেম কনফিগারেশনে নির্ধারিত আছে — এখান থেকে পরিবর্তন করা যাবে না।", "Webhook secret is set via environment configuration and cannot be rotated here.") });
      return;
    }
    workspaceStore.webhookSecret = crypto.randomBytes(24).toString("hex");
    persistWorkspaceStore();
    res.json({ ok: true, webhookSecret: workspaceStore.webhookSecret });
  });

  app.get("/api/subscription/coupons", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: tSrv(lang, "শুধু সুপার অ্যাডমিন কুপন পরিচালনা করতে পারবেন।", "Only Super Admin can manage coupons.") });
      return;
    }
    res.json({ ok: true, coupons: workspaceStore.coupons || [] });
  });

  app.post("/api/subscription/coupons/save", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: tSrv(lang, "শুধু সুপার অ্যাডমিন কুপন তৈরি করতে পারবেন।", "Only Super Admin can save coupons.") });
      return;
    }
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
    const code = String(body.code || "").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "").slice(0, 24);
    if (code.length < 3) {
      res.status(400).json({ error: tSrv(lang, "সঠিক কুপন কোড দিন (কমপক্ষে ৩ অক্ষর A-Z/0-9)।", "Enter a valid coupon code (min 3 chars A-Z/0-9).") });
      return;
    }
    const type = body.type === "flat" ? "flat" : "pct";
    const value = Math.max(0, Number(body.value) || 0);
    if (!(value > 0) || (type === "pct" && value > 100)) {
      res.status(400).json({ error: tSrv(lang, "সঠিক ছাড়ের মান দিন (% হলে সর্বোচ্চ ১০০)।", "Enter a valid discount value (max 100 for %).") });
      return;
    }
    const id = String(body.id || "").trim() || `cp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
    const maxUses = Math.max(0, Math.round(Number(body.maxUses) || 0));
    const minPrice = Math.max(0, Number(body.minPrice) || 0);
    const expiryDate = typeof body.expiryDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.expiryDate.trim()) ? body.expiryDate.trim() : "";
    const active = body.active !== false;
    const note = String(body.note || "").trim().slice(0, 120);
    const list = workspaceStore.coupons || [];
    const dup = list.find((c) => c.code === code && c.id !== id);
    if (dup) {
      res.status(409).json({ error: tSrv(lang, "এই নামের কুপন কোড আগেই আছে!", "A coupon with this code already exists!") });
      return;
    }
    const existing = list.find((c) => c.id === id);
    if (existing) {
      Object.assign(existing, { code, type, value, maxUses, minPrice, expiryDate, active, note });
    } else {
      workspaceStore.coupons.unshift({ id, code, type, value, maxUses, usedCount: 0, minPrice, expiryDate, active, note, createdAt: Date.now() });
      workspaceStore.coupons = workspaceStore.coupons.slice(0, 100);
    }
    persistWorkspaceStore();
    res.json({ ok: true, coupons: workspaceStore.coupons });
  });

  app.post("/api/subscription/coupons/delete", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: tSrv(lang, "অনুমতি নেই।", "Forbidden.") });
      return;
    }
    const id = String(req.body?.id || "").trim();
    workspaceStore.coupons = (workspaceStore.coupons || []).filter((c) => c.id !== id);
    persistWorkspaceStore();
    res.json({ ok: true, coupons: workspaceStore.coupons });
  });

  app.post("/api/subscription/coupons/validate", (req, res) => {
    const lang = reqLang(req);
    const planKeyRaw = String(req.body?.planKey || "monthly").trim().toLowerCase() as SubscriptionPlanKey;
    const planCfg = workspaceStore.subscriptionConfig.plans[SUB_PLAN_KEYS.includes(planKeyRaw) ? planKeyRaw : "monthly"];
    const basePrice = Number(planCfg?.price || 0);
    const code = String(req.body?.code || "").trim();
    if (!code) {
      res.status(400).json({ error: tSrv(lang, "কুপন কোড লিখুন।", "Enter a coupon code.") });
      return;
    }
    const chk = applyCouponToPrice(code, basePrice, lang);
    if (!chk.ok) {
      res.status(400).json({ error: chk.error });
      return;
    }
    res.json(chk);
  });

  app.post("/api/subscription/request", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    let acc: ServerAccount | undefined;
    if (claims) {
      if (claims.id === "legacy-super-admin" || claims.role === "super_admin") {
        res.status(400).json({ error: tSrv(lang, "সুপার অ্যাডমিনের কোনো সাবস্ক্রিপশন প্রয়োজন নেই।", "Super Admin does not require a subscription.") });
        return;
      }
      acc = workspaceStore.accounts.find((a) => a.id === claims.id);
    } else {
      const identity = typeof req.body?.identity === "string" ? req.body.identity.trim().toLowerCase() : "";
      const password = typeof req.body?.password === "string" ? req.body.password : "";
      if (!identity || !password) {
        res.status(401).json({ error: tSrv(lang, "অনুরোধ পাঠাতে লগইন তথ্য দিন।", "Provide login credentials to submit request.") });
        return;
      }
      acc = workspaceStore.accounts.find((a) =>
        [a.username, a.email, a.phone].some((v) => String(v || "").trim().toLowerCase() === identity)
      );
      if (!acc || !verifyServerPass(password, acc.passwordHash)) {
        res.status(401).json({ error: tSrv(lang, "ইউজারনেম বা পাসওয়ার্ড সঠিক নয়।", "Invalid username or password.") });
        return;
      }
    }
    if (!acc) {
      res.status(404).json({ error: tSrv(lang, "অ্যাকাউন্ট পাওয়া যায়নি।", "Account not found.") });
      return;
    }
    if (acc.status === "suspended") {
      res.status(403).json({ error: tSrv(lang, "অ্যাকাউন্ট ব্লক (Suspended) করা আছে।", "Account is suspended.") });
      return;
    }
    if (acc.ownerAccountId) {
      res.status(403).json({ error: tSrv(lang, "সাবস্ক্রিপশন নবায়ন শুধুমাত্র মূল এজেন্সি মালিকের অ্যাকাউন্ট থেকে করা যাবে।", "Subscriptions can only be renewed from the main Agency Owner account.") });
      return;
    }

    const planKeyRaw = String(req.body?.planKey || "").trim().toLowerCase() as SubscriptionPlanKey;
    if (!SUB_PLAN_KEYS.includes(planKeyRaw)) {
      res.status(400).json({ error: tSrv(lang, "সঠিক প্ল্যান নির্বাচন করুন (Daily, Weekly, Monthly, Yearly, Lifetime)।", "Please select a valid plan (Daily, Weekly, Monthly, Yearly, Lifetime).") });
      return;
    }
    const planCfg = workspaceStore.subscriptionConfig.plans[planKeyRaw];
    if (!planCfg || planCfg.enabled === false) {
      res.status(400).json({ error: tSrv(lang, "এই প্ল্যানটি বর্তমানে বন্ধ আছে।", "This plan is currently disabled.") });
      return;
    }

    const method = String(req.body?.method || "bKash").trim().slice(0, 30) || "bKash";
    const trxId = String(req.body?.trxId || "").trim().slice(0, 60);
    const senderPhone = String(req.body?.senderPhone || acc.phone || "").trim().slice(0, 30);
    const note = String(req.body?.note || "").trim().slice(0, 250);
    if (!trxId && !note && method !== "Permission Request") {
      res.status(400).json({ error: tSrv(lang, "পেমেন্ট TrxID অথবা নোট লিখুন।", "Please enter payment TrxID or a note.") });
      return;
    }
    const couponCheck = applyCouponToPrice(req.body?.couponCode, planCfg.price, lang);
    if (!couponCheck.ok) {
      res.status(400).json({ error: couponCheck.error });
      return;
    }
    const finalPrice = couponCheck.finalPrice;

    const reqItem: SubscriptionRequest = {
      id: `sub_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      userId: acc.id,
      userNumber: acc.userNumber,
      name: acc.name,
      username: acc.username,
      phone: acc.phone,
      email: acc.email,
      planKey: planKeyRaw,
      planLabel: planCfg.label,
      days: planCfg.days,
      price: finalPrice,
      ...(couponCheck.code ? { couponCode: couponCheck.code, originalPrice: couponCheck.originalPrice, discount: couponCheck.discount } : {}),
      method,
      trxId,
      senderPhone,
      note,
      status: "pending",
      createdAt: Date.now(),
      time: fmtSrvTime("en"),
    };
    workspaceStore.subscriptionRequests.unshift(reqItem);
    workspaceStore.subscriptionRequests = workspaceStore.subscriptionRequests.slice(0, 250);

    // Check if verified gateway webhook payment with matching TrxID already arrived
    let autoActivated = false;
    let freshToken: string | undefined;
    if (workspaceStore.subscriptionConfig.autoActivateOnPaid !== false && trxId.length >= 4 && method !== "Permission Request") {
      const txLower = trxId.toLowerCase();
      const verifiedWh = workspaceStore.webhookPayments.find(
        (p) => p.status === "verified" && String(p.trxId || "").trim().toLowerCase() === txLower && Number(p.amount) >= Number(finalPrice)
      );
      if (verifiedWh) {
        verifiedWh.status = "claimed";
        verifiedWh.claimedAt = Date.now();
        verifiedWh.claimedBy = acc.username;
        activateSubscriptionForAccount(acc, reqItem, "auto_payment_gateway", tSrv(lang, `অটো পেমেন্ট ভেরিফাইড (${verifiedWh.method} · ${verifiedWh.trxId})`, `Auto Payment Verified (${verifiedWh.method} · ${verifiedWh.trxId})`));
        autoActivated = true;
        freshToken = signAuthToken({ id: acc.id, username: acc.username, role: acc.role, name: acc.name });
        issueRememberCookie(req, res, acc, false);
      }
    }

    persistWorkspaceStore();
    notifySuperAdminsSubscription(
      autoActivated
        ? `⚡ Auto-activated plan: ${acc.name} (@${acc.username}) — ${planCfg.label} (৳${planCfg.price} · ${trxId})`
        : `💎 Subscription request: ${acc.name} (@${acc.username}) — ${planCfg.label} (৳${planCfg.price})${trxId ? ` · Trx: ${trxId}` : ""}`,
      acc,
      reqItem.id,
      autoActivated
    );
    void sendPushToTargets(
      { superAdmins: true, excludeUserIds: [acc.id], prefKey: "payment" },
      {
        title: autoActivated ? "⚡ অটো সাবস্ক্রিপশন চালু" : "💎 নতুন সাবস্ক্রিপশন রিকোয়েস্ট",
        body: `${acc.name} (@${acc.username}) — ${planCfg.label} (৳${planCfg.price})`,
        tag: `subreq-${reqItem.id}`,
      }
    );
    broadcastCommunity();
    if (autoActivated) {
      broadcastTeamEvent({
        type: "subscription_auto_activated",
        userId: acc.id,
        username: acc.username,
        account: sanitizeAccountForClient(acc),
        request: reqItem,
        subscriptionRequests: workspaceStore.subscriptionRequests,
      });
      broadcastTeamEvent({
        type: "subscription_updated",
        request: reqItem,
        subscriptionRequests: workspaceStore.subscriptionRequests,
      });
    } else {
      broadcastTeamEvent({
        type: "subscription_request",
        request: reqItem,
        subscriptionRequests: workspaceStore.subscriptionRequests,
      });
    }
    res.json({
      ok: true,
      autoActivated,
      request: reqItem,
      ...(autoActivated ? { token: freshToken, account: sanitizeAccountForClient(acc) } : {}),
    });
  });

  app.post("/api/subscription/request-status", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    let acc: ServerAccount | undefined;
    if (claims) {
      acc = workspaceStore.accounts.find((a) => a.id === claims.id);
    } else {
      const identity = typeof req.body?.identity === "string" ? req.body.identity.trim().toLowerCase() : "";
      const password = typeof req.body?.password === "string" ? req.body.password : "";
      if (!identity || !password) {
        res.status(401).json({ error: tSrv(lang, "অনুমতি নেই।", "Unauthorized.") });
        return;
      }
      acc = workspaceStore.accounts.find((a) =>
        [a.username, a.email, a.phone].some((v) => String(v || "").trim().toLowerCase() === identity)
      );
      if (!acc || !verifyServerPass(password, acc.passwordHash)) {
        res.status(401).json({ error: tSrv(lang, "লগইন তথ্য সঠিক নয়।", "Invalid login credentials.") });
        return;
      }
    }
    if (!acc) {
      res.status(404).json({ error: tSrv(lang, "অ্যাকাউন্ট পাওয়া যায়নি।", "Account not found.") });
      return;
    }
    const requestId = String(req.body?.requestId || "").trim();
    const reqItem = requestId
      ? workspaceStore.subscriptionRequests.find((r) => r.id === requestId && r.userId === acc!.id)
      : workspaceStore.subscriptionRequests.find((r) => r.userId === acc!.id);
    if (!reqItem) {
      res.status(404).json({ error: tSrv(lang, "রিকোয়েস্ট পাওয়া যায়নি।", "Request not found.") });
      return;
    }
    const isNowActive = reqItem.status === "approved" && acc.status === "active" && !isServerAccountExpired(acc);
    let token: string | undefined;
    if (isNowActive) {
      token = signAuthToken({ id: acc.id, username: acc.username, role: acc.role, name: acc.name });
      issueRememberCookie(req, res, acc, false);
    }
    res.json({
      ok: true,
      status: reqItem.status,
      autoActivated: isNowActive,
      request: reqItem,
      ...(isNowActive ? { token, account: sanitizeAccountForClient(acc) } : {}),
    });
  });

  app.post("/api/subscription/checkout", async (req, res) => {
    const lang = reqLang(req);
    const storeId = String(process.env.SSLCOMMERZ_STORE_ID || "").trim();
    const storePass = String(process.env.SSLCOMMERZ_STORE_PASS || "").trim();
    if (!storeId || !storePass) {
      res.status(400).json({ error: tSrv(lang, "অনলাইন পেমেন্ট গেটওয়ে এখনো সক্রিয় করা হয়নি। পেমেন্ট করে TrxID দিন।", "Online payment gateway is not active yet. Pay manually and enter your TrxID.") });
      return;
    }
    const claims = extractBearer(req);
    let acc: ServerAccount | undefined;
    if (claims) {
      if (claims.id === "legacy-super-admin" || claims.role === "super_admin") {
        res.status(400).json({ error: tSrv(lang, "সুপার অ্যাডমিনের সাবস্ক্রিপশন প্রয়োজন নেই।", "Super Admin does not require a subscription.") });
        return;
      }
      acc = workspaceStore.accounts.find((a) => a.id === claims.id);
    } else {
      const identity = typeof req.body?.identity === "string" ? req.body.identity.trim().toLowerCase() : "";
      const password = typeof req.body?.password === "string" ? req.body.password : "";
      if (!identity || !password) {
        res.status(401).json({ error: tSrv(lang, "চেকআউটের জন্য লগইন তথ্য দিন।", "Provide login credentials for checkout.") });
        return;
      }
      acc = workspaceStore.accounts.find((a) =>
        [a.username, a.email, a.phone].some((v) => String(v || "").trim().toLowerCase() === identity)
      );
      if (!acc || !verifyServerPass(password, acc.passwordHash)) {
        res.status(401).json({ error: tSrv(lang, "ইউজারনেম বা পাসওয়ার্ড সঠিক নয়।", "Invalid username or password.") });
        return;
      }
    }
    if (!acc || acc.status === "suspended") {
      res.status(403).json({ error: tSrv(lang, "অ্যাকাউন্ট সক্রিয় নয় বা ব্লক করা আছে।", "Account is inactive or suspended.") });
      return;
    }
    if (acc.ownerAccountId) {
      res.status(403).json({ error: tSrv(lang, "সাবস্ক্রিপশন পেমেন্ট শুধুমাত্র মূল এজেন্সি মালিকের অ্যাকাউন্ট থেকে করা যাবে।", "Subscription checkout is only allowed from the main Agency Owner account.") });
      return;
    }

    const planKeyRaw = String(req.body?.planKey || "").trim().toLowerCase() as SubscriptionPlanKey;
    if (!SUB_PLAN_KEYS.includes(planKeyRaw)) {
      res.status(400).json({ error: tSrv(lang, "সঠিক প্ল্যান নির্বাচন করুন।", "Please select a valid plan.") });
      return;
    }
    const planCfg = workspaceStore.subscriptionConfig.plans[planKeyRaw];
    if (!planCfg || planCfg.enabled === false || !(planCfg.price > 0)) {
      res.status(400).json({ error: tSrv(lang, "এই প্ল্যানটি অনলাইন পেমেন্টের জন্য উপযোগী নয়।", "This plan is not eligible for online checkout.") });
      return;
    }

    const couponCheck = applyCouponToPrice(req.body?.couponCode, planCfg.price, lang);
    if (!couponCheck.ok) {
      res.status(400).json({ error: couponCheck.error });
      return;
    }
    const checkoutAmount = Math.max(10, couponCheck.finalPrice);

    const reqId = `sub_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const tranId = `SUB_${reqId}`;
    const reqItem: SubscriptionRequest = {
      id: reqId,
      userId: acc.id,
      userNumber: acc.userNumber,
      name: acc.name,
      username: acc.username,
      phone: acc.phone,
      email: acc.email,
      planKey: planKeyRaw,
      planLabel: planCfg.label,
      days: planCfg.days,
      price: checkoutAmount,
      ...(couponCheck.code ? { couponCode: couponCheck.code, originalPrice: couponCheck.originalPrice, discount: couponCheck.discount } : {}),
      method: "Online Gateway",
      trxId: tranId,
      senderPhone: acc.phone,
      note: "SSLCommerz Online Checkout",
      status: "pending",
      createdAt: Date.now(),
      time: fmtSrvTime("en"),
    };
    workspaceStore.subscriptionRequests.unshift(reqItem);
    workspaceStore.subscriptionRequests = workspaceStore.subscriptionRequests.slice(0, 250);
    persistWorkspaceStore();

    const rawBase = String(process.env.APP_URL || "").trim().replace(/\/+$/, "") || `${req.protocol}://${req.get("host") || ""}`;
    const apiBase = process.env.SSLCOMMERZ_IS_LIVE === "true"
      ? "https://securepay.sslcommerz.com"
      : "https://sandbox.sslcommerz.com";

    try {
      const form = new URLSearchParams({
        store_id: storeId,
        store_passwd: storePass,
        total_amount: String(checkoutAmount),
        currency: "BDT",
        tran_id: tranId,
        success_url: `${rawBase}/api/subscription/sslcommerz/callback?state=success&reqId=${encodeURIComponent(reqId)}&lang=${lang}`,
        fail_url: `${rawBase}/api/subscription/sslcommerz/callback?state=fail&reqId=${encodeURIComponent(reqId)}&lang=${lang}`,
        cancel_url: `${rawBase}/api/subscription/sslcommerz/callback?state=cancel&reqId=${encodeURIComponent(reqId)}&lang=${lang}`,
        ipn_url: `${rawBase}/api/subscription/sslcommerz/callback?state=ipn&reqId=${encodeURIComponent(reqId)}&lang=${lang}`,
        shipping_method: "NO",
        product_name: `Subscription: ${planCfg.label}`,
        product_category: "SaaS Subscription",
        product_profile: "non-physical-goods",
        cus_name: acc.name || acc.username,
        cus_email: acc.email || "user@example.com",
        cus_add1: "Dhaka",
        cus_city: "Dhaka",
        cus_country: "Bangladesh",
        cus_phone: acc.phone || "01700000000",
      });
      const gwRes = await fetch(`${apiBase}/gwprocess/v4/api.php`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: form.toString(),
      });
      const gwData = (await gwRes.json()) as { status?: string; GatewayPageURL?: string; failedreason?: string };
      if (gwData?.status !== "SUCCESS" || !gwData.GatewayPageURL) {
        res.status(502).json({ error: gwData?.failedreason || tSrv(lang, "পেমেন্ট গেটওয়ে সেশন তৈরি করা যায়নি।", "Could not create payment gateway session.") });
        return;
      }
      res.json({ ok: true, requestId: reqId, tranId, gatewayUrl: gwData.GatewayPageURL });
    } catch (err: unknown) {
      res.status(502).json({ error: err instanceof Error ? err.message : tSrv(lang, "গেটওয়ে সংযোগ ব্যর্থ হয়েছে।", "Payment gateway connection failed.") });
    }
  });

  app.all("/api/subscription/sslcommerz/callback", express.urlencoded({ extended: false }), async (req, res) => {
    const lang = reqLang(req);
    const state = String(req.query?.state || "").toLowerCase();
    const reqId = String(req.query?.reqId || "").trim();
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, string>;
    const valId = String(body.val_id || req.query?.val_id || "").trim();
    const tranId = String(body.tran_id || "").trim();

    const storeId = String(process.env.SSLCOMMERZ_STORE_ID || "").trim();
    const storePass = String(process.env.SSLCOMMERZ_STORE_PASS || "").trim();
    const apiBase = process.env.SSLCOMMERZ_IS_LIVE === "true"
      ? "https://securepay.sslcommerz.com"
      : "https://sandbox.sslcommerz.com";

    const sendPopupResultHtml = (ok: boolean, title: string, desc: string) => {
      const btnText = tSrv(lang, "অ্যাপে ফিরে যান", "Return to App");
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.send(`<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head><body style="font-family:Arial,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#f3f5fb;color:#0f172a;text-align:center;padding:24px"><div style="background:#fff;padding:28px;border-radius:16px;max-width:420px;box-shadow:0 12px 30px rgba(0,0,0,.08)"><div style="font-size:40px;margin-bottom:10px">${ok ? "✅" : "⚠️"}</div><h2 style="margin:0 0 8px">${title}</h2><p style="margin:0 0 18px;color:#475569;font-size:14px;line-height:1.5">${desc}</p><button onclick="if(window.opener){window.close();}else{location.href='/';}" style="background:#3157e8;color:#fff;border:0;padding:10px 18px;border-radius:9px;font-weight:700;cursor:pointer">${btnText}</button><script>setTimeout(function(){if(window.opener){try{window.close();}catch(e){}}},1800);</script></div></body></html>`);
    };

    if ((state !== "success" && state !== "ipn") || !valId || !storeId || !storePass) {
      if (state === "ipn") { res.json({ ok: false }); return; }
      sendPopupResultHtml(false, tSrv(lang, "পেমেন্ট সম্পন্ন হয়নি", "Payment Not Completed"), tSrv(lang, "পেমেন্ট বাতিল বা ব্যর্থ হয়েছে। আবার চেষ্টা করুন।", "Payment was cancelled or failed. Please try again."));
      return;
    }

    const reqItem = workspaceStore.subscriptionRequests.find(
      (r) => (reqId && r.id === reqId) || (tranId && r.trxId === tranId)
    );
    if (!reqItem) {
      if (state === "ipn") { res.status(404).json({ ok: false }); return; }
      sendPopupResultHtml(false, tSrv(lang, "অর্ডার পাওয়া যায়নি", "Order Not Found"), tSrv(lang, "সাবস্ক্রিপশন অর্ডার খুঁজে পাওয়া যায়নি।", "Subscription order could not be found."));
      return;
    }

    try {
      const vUrl = `${apiBase}/validator/api/validationserverAPI.php?val_id=${encodeURIComponent(valId)}&store_id=${encodeURIComponent(storeId)}&store_passwd=${encodeURIComponent(storePass)}&v=1&format=json`;
      const vRes = await fetch(vUrl);
      const vData = (await vRes.json()) as { status?: string; tran_id?: string; amount?: string; currency?: string; bank_tran_id?: string; card_type?: string };
      const validStatus = vData?.status === "VALID" || vData?.status === "VALIDATED";
      const validAmount = Number(vData?.amount || 0) >= Number(reqItem.price);
      const validTran = !vData?.tran_id || vData.tran_id === `SUB_${reqItem.id}` || vData.tran_id === reqItem.trxId;
      if (!validStatus || !validAmount || !validTran) {
        if (state === "ipn") { res.status(400).json({ ok: false }); return; }
        sendPopupResultHtml(false, tSrv(lang, "ভেরিফিকেশন ব্যর্থ", "Verification Failed"), tSrv(lang, "গেটওয়ে পেমেন্ট যাচাই সফল হয়নি।", "Gateway payment verification failed."));
        return;
      }

      if (reqItem.status === "pending") {
        const acc = workspaceStore.accounts.find((a) => a.id === reqItem.userId);
        if (acc && acc.status !== "suspended") {
          const whItem: WebhookPaymentItem = {
            id: `wh_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
            trxId: vData.bank_tran_id || valId,
            amount: Number(vData.amount || reqItem.price),
            method: String(vData.card_type || "SSLCommerz").slice(0, 30),
            senderPhone: acc.phone,
            customerName: acc.name,
            note: `Verified SSLCommerz (${reqItem.planLabel})`,
            source: "sslcommerz_verified",
            status: "claimed",
            claimedAt: Date.now(),
            claimedBy: acc.username,
            ts: Date.now(),
            time: fmtSrvTime("en"),
          };
          workspaceStore.webhookPayments.unshift(whItem);
          workspaceStore.webhookPayments = workspaceStore.webhookPayments.slice(0, 120);
          activateSubscriptionForAccount(acc, reqItem, "sslcommerz_auto", `Auto Online Payment (${whItem.method} · ${whItem.trxId})`);
          persistWorkspaceStore();
          notifySuperAdminsSubscription(`⚡ Online payment plan activated: ${acc.name} (@${acc.username}) — ${reqItem.planLabel} (৳${whItem.amount})`, acc, reqItem.id, true);
          void sendPushToTargets(
            { superAdmins: true, userIds: [acc.id], prefKey: "payment" },
            {
              title: "⚡ অনলাইন পেমেন্ট সফল ও প্ল্যান চালু!",
              body: `${acc.name} — ${reqItem.planLabel} (৳${whItem.amount})`,
              tag: `sslcommerz-${reqItem.id}`,
            }
          );
          broadcastCommunity();
          broadcastTeamEvent({
            type: "subscription_auto_activated",
            userId: acc.id,
            username: acc.username,
            account: sanitizeAccountForClient(acc),
            request: reqItem,
            subscriptionRequests: workspaceStore.subscriptionRequests,
          });
          broadcastTeamEvent({
            type: "subscription_updated",
            request: reqItem,
            subscriptionRequests: workspaceStore.subscriptionRequests,
          });
        }
      }

      if (state === "ipn") { res.json({ ok: true }); return; }
      sendPopupResultHtml(true, tSrv(lang, "পেমেন্ট সফল ও প্ল্যান চালু হয়েছে!", "Payment Successful & Plan Activated!"), tSrv(lang, "আপনার সাবস্ক্রিপশন স্বয়ংক্রিয়ভাবে সক্রিয় হয়েছে। এখন মূল স্ক্রিনে ফিরে যান।", "Your subscription has been activated automatically. You may return to the app now."));
    } catch {
      if (state === "ipn") { res.status(502).json({ ok: false }); return; }
      sendPopupResultHtml(false, tSrv(lang, "যাচাইয়ে ত্রুটি", "Verification Error"), tSrv(lang, "পেমেন্ট যাচাই করতে সমস্যা হয়েছে।", "There was an error verifying the payment."));
    }
  });

  app.get("/api/subscription/requests", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "অনুমতি নেই।", "Unauthorized.") });
      return;
    }
    recordActiveHttpSession(req, claims);
    const isSuper = claims.role === "super_admin" || claims.id === "legacy-super-admin";
    const selfAcc = workspaceStore.accounts.find((a) => a.id === claims.id);
    const ownerId = selfAcc?.ownerAccountId || claims.id;
    res.json({
      ok: true,
      subscriptionRequests: isSuper
        ? workspaceStore.subscriptionRequests
        : workspaceStore.subscriptionRequests.filter((r) => r.userId === ownerId),
    });
  });

  app.post("/api/subscription/decision", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: tSrv(lang, "শুধু সুপার অ্যাডমিন সাবস্ক্রিপশন অনুমোদন বা বাতিল করতে পারবেন।", "Only Super Admin can approve or reject subscriptions.") });
      return;
    }
    const requestId = String(req.body?.requestId || "").trim();
    const action = req.body?.action === "reject" ? "reject" : "approve";
    const adminNote = String(req.body?.adminNote || "").trim().slice(0, 200);
    const grantBypass = Boolean(req.body?.grantBypass);
    const reqItem = workspaceStore.subscriptionRequests.find((r) => r.id === requestId);
    if (!reqItem) {
      res.status(404).json({ error: tSrv(lang, "সাবস্ক্রিপশন রিকোয়েস্ট পাওয়া যায়নি।", "Subscription request not found.") });
      return;
    }

    const acc = workspaceStore.accounts.find((a) => a.id === reqItem.userId);
    if (action === "approve") {
      activateSubscriptionForAccount(acc, reqItem, claims.username, adminNote, grantBypass);
    } else {
      reqItem.status = "rejected";
      reqItem.adminNote = adminNote;
      reqItem.decidedBy = claims.username;
      reqItem.decidedAt = Date.now();
    }
    persistWorkspaceStore();
    broadcastCommunity();
    if (acc) {
      void sendPushToTargets(
        { userIds: [acc.id] },
        {
          title: action === "approve" ? "✅ সাবস্ক্রিপশন অনুমোদিত হয়েছে" : "❌ সাবস্ক্রিপশন বাতিল হয়েছে",
          body: `${reqItem.planLabel}${adminNote ? ` · ${adminNote}` : ""}`,
          tag: `subdec-${reqItem.id}`,
        }
      );
    }
    if (action === "approve" && acc) {
      broadcastTeamEvent({
        type: "subscription_auto_activated",
        userId: acc.id,
        username: acc.username,
        account: sanitizeAccountForClient(acc),
        request: reqItem,
        subscriptionRequests: workspaceStore.subscriptionRequests,
      });
    }
    broadcastTeamEvent({
      type: "subscription_updated",
      request: reqItem,
      subscriptionRequests: workspaceStore.subscriptionRequests,
    });
    res.json({
      ok: true,
      request: reqItem,
      account: acc ? sanitizeAccountForClient(acc) : null,
      subscriptionRequests: workspaceStore.subscriptionRequests,
    });
  });

  app.post("/api/accounts/upsert", async (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims || (claims.role !== "super_admin" && claims.role !== "admin")) {
      res.status(403).json({ error: tSrv(lang, "শুধু অ্যাডমিন/সুপার অ্যাডমিন অ্যাকাউন্ট পরিচালনা করতে পারবেন।", "Only Admin or Super Admin can manage accounts.") });
      return;
    }
    const callerAcc = claims.id === "legacy-super-admin" ? null : workspaceStore.accounts.find((a) => a.id === claims.id);
    if (claims.role !== "super_admin" && callerAcc?.ownerAccountId) {
      res.status(403).json({ error: tSrv(lang, "সাব-অ্যাডমিনরা টিম ম্যানেজার ট্যাব থেকে কেবল নিজের অফিসের স্টাফ পরিচালনা করতে পারবেন।", "Sub-admins must use the Agency Team endpoint.") });
      return;
    }
    const item = req.body?.account as Record<string, unknown> | undefined;
    if (!item || typeof item !== "object") {
      res.status(400).json({ error: tSrv(lang, "অবৈধ অ্যাকাউন্ট ডেটা।", "Invalid account data.") });
      return;
    }
    const id = String(item.id || `u_${Date.now().toString(36)}`);
    const username = String(item.username || "").trim().toLowerCase();
    if (!username || isSuperAdminReservedUsername(username)) {
      res.status(400).json({ error: tSrv(lang, "সঠিক ইউজারনেম দিন।", "Please enter a valid username.") });
      return;
    }
    if (workspaceStore.accounts.some((a) => a.id !== id && a.username === username)) {
      res.status(409).json({ error: tSrv(lang, "এই ইউজারনেম আগেই নেওয়া হয়েছে।", "This username is already taken.") });
      return;
    }
    const existing = workspaceStore.accounts.find((a) => a.id === id);
    const prevStatus = existing?.status || "";
    if (claims.role !== "super_admin" && existing && (existing.ownerAccountId || existing.role === "user" || existing.role === "super_admin")) {
      res.status(403).json({ error: tSrv(lang, "ক্রেতা বা অন্যান্য এজেন্সি অ্যাকাউন্ট পরিবর্তন করার অনুমতি নেই।", "Not allowed to edit tenant or super-admin accounts.") });
      return;
    }
    const rawPass = typeof item.plainPassword === "string" && item.plainPassword.length >= 6 ? item.plainPassword : "";
    const reqRole = typeof item.role === "string" ? item.role.trim() : "";
    const allowedRoles = new Set(["user", "staff", "admin"]);
    const rawOwnerId = typeof item.ownerAccountId === "string" ? item.ownerAccountId.trim() : undefined;
    const nextOwnerAccountId = claims.role === "super_admin"
      ? (rawOwnerId !== undefined
        ? (rawOwnerId && workspaceStore.accounts.some((a) => a.id === rawOwnerId && !a.ownerAccountId && a.role === "user") ? rawOwnerId : "")
        : (existing?.ownerAccountId || ""))
      : "";
    let nextRole = claims.role === "super_admin"
      ? (reqRole === "super_admin" && existing?.role === "super_admin" ? "super_admin" : (allowedRoles.has(reqRole) ? reqRole : (existing?.role || "user")))
      : "staff";
    if (nextOwnerAccountId && nextRole !== "admin" && nextRole !== "staff") {
      nextRole = "staff";
    }
    const nextExplicitAdmin = claims.role === "super_admin"
      ? (nextRole === "admin" ? (item.explicitAdminRole !== undefined ? Boolean(item.explicitAdminRole) : true) : false)
      : Boolean(existing?.explicitAdminRole);
    const nextBypass = claims.role === "super_admin" && item.subscriptionBypass !== undefined
      ? Boolean(item.subscriptionBypass)
      : Boolean(existing?.subscriptionBypass);
    const nextStatus = String(item.status || existing?.status || "active");
    const reqReason = typeof req.body?.reason === "string"
      ? req.body.reason.trim().slice(0, 600)
      : (typeof item.statusReason === "string" ? item.statusReason.trim().slice(0, 600) : "");
    const statusChanged = Boolean(existing && prevStatus !== nextStatus);
    const nextStatusReason = nextStatus === "suspended"
      ? (reqReason || (statusChanged ? "" : String(existing?.statusReason || "")))
      : "";
    const updated: ServerAccount = {
      id,
      userNumber: Number(item.userNumber) || existing?.userNumber || workspaceStore.nextUserId++,
      name: String(item.name || existing?.name || username).slice(0, 80),
      username,
      email: String(item.email || existing?.email || "").trim().toLowerCase(),
      phone: String(item.phone || existing?.phone || "").trim(),
      passwordHash: rawPass ? hashServerPass(rawPass) : (existing?.passwordHash || hashServerPass(crypto.randomBytes(12).toString("hex"))),
      role: nextRole,
      explicitAdminRole: nextExplicitAdmin,
      ownerAccountId: nextOwnerAccountId || undefined,
      createdByAccountId: existing?.createdByAccountId || claims.id,
      plan: String(item.plan || existing?.plan || "Trial"),
      expiryDate: String(item.expiryDate ?? existing?.expiryDate ?? ""),
      subscriptionBypass: nextBypass,
      status: nextStatus,
      statusReason: nextStatusReason,
      statusUpdatedAt: statusChanged ? Date.now() : existing?.statusUpdatedAt,
      statusUpdatedBy: statusChanged ? claims.username : existing?.statusUpdatedBy,
      lastLogin: String(item.lastLogin || existing?.lastLogin || ""),
      loginCount: Number(item.loginCount ?? existing?.loginCount ?? 0),
      updatedAt: Date.now(),
      permissions: ((item.permissions || item.perms) && typeof (item.permissions || item.perms) === "object"
        ? (item.permissions || item.perms)
        : existing?.permissions) as Record<string, unknown> | undefined,
      referralCode: existing?.referralCode || generateReferralCode(Number(item.userNumber) || existing?.userNumber || workspaceStore.nextUserId, username),
      referredByAccountId: existing?.referredByAccountId,
      referredByCode: existing?.referredByCode,
      referralRewarded: existing?.referralRewarded,
      twoFactor: existing?.twoFactor,
      deleteSecretPin: existing?.deleteSecretPin,
      requireDeletePin: existing?.requireDeletePin,
    };
    if (existing) {
      Object.assign(existing, updated);
    } else {
      workspaceStore.accounts.push(updated);
    }
    (workspaceStore.rememberSessions || []).forEach((s) => {
      if (s.userId === updated.id) {
        s.role = updated.role;
        s.username = updated.username;
      }
    });
    if (updated.status !== "active") {
      revokeUserRememberSessions({ userId: updated.id });
      httpActiveSessions.delete(updated.username.toLowerCase());
    }
    persistWorkspaceStore();
    broadcastLiveSessionsToAdmins(true);

    let emailNotice: { sent: boolean; skipped?: boolean; error?: string } | null = null;
    const shouldNotify = req.body?.notifyEmail === true || (req.body?.notifyEmail !== false && reqReason.length > 0);
    if (claims.role === "super_admin" && statusChanged && shouldNotify && (nextStatus === "suspended" || (prevStatus === "suspended" && nextStatus === "active"))) {
      emailNotice = await sendAccountModerationEmail({
        toEmail: updated.email,
        name: updated.name,
        username: updated.username,
        action: nextStatus === "suspended" ? "suspend" : "activate",
        reason: reqReason,
        lang,
      });
    }

    res.json({ ok: true, account: sanitizeAccountForClient(updated), emailNotice });
  });

  app.post("/api/accounts/delete", async (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: tSrv(lang, "শুধু সুপার অ্যাডমিন অ্যাকাউন্ট ডিলিট করতে পারবেন।", "Only Super Admin can delete accounts.") });
      return;
    }
    const id = String(req.body?.id || "");
    const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 600) : "";
    const notifyEmail = req.body?.notifyEmail !== false;
    const targetAcc = workspaceStore.accounts.find((a) => a.id === id) || null;
    const deletedAccs = workspaceStore.accounts.filter((a) => a.id === id || a.ownerAccountId === id);
    const childIds = deletedAccs.filter((a) => a.ownerAccountId === id).map((a) => a.id);
    workspaceStore.accounts = workspaceStore.accounts.filter((a) => a.id !== id && a.ownerAccountId !== id);
    workspaceStore.subscriptionRequests = workspaceStore.subscriptionRequests.filter((r) => r.userId !== id);
    revokeUserRememberSessions({ userId: id });
    childIds.forEach((cid) => revokeUserRememberSessions({ userId: cid }));
    deletedAccs.forEach((acc) => httpActiveSessions.delete(acc.username.toLowerCase()));
    persistWorkspaceStore();
    broadcastLiveSessionsToAdmins(true);

    let emailNotice: { sent: boolean; skipped?: boolean; error?: string } | null = null;
    if (notifyEmail && targetAcc?.email) {
      emailNotice = await sendAccountModerationEmail({
        toEmail: targetAcc.email,
        name: targetAcc.name,
        username: targetAcc.username,
        action: "delete",
        reason,
        lang,
      });
    } else if (notifyEmail && targetAcc && !targetAcc.email) {
      emailNotice = { sent: false, skipped: true, error: "no_email" };
    }

    res.json({ ok: true, removedSubAccounts: childIds.length, emailNotice });
  });

  app.post("/api/superadmin/sync-accounts", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: tSrv(lang, "শুধু সুপার অ্যাডমিন এই রিস্টোর চালাতে পারবেন।", "Only Super Admin can restore accounts.") });
      return;
    }
    const incomingList = Array.isArray(req.body?.accounts) ? req.body.accounts : [];
    const incomingDbs = req.body?.userDbs && typeof req.body.userDbs === "object" ? (req.body.userDbs as Record<string, Record<string, unknown>>) : {};
    const incomingAdminProf = req.body?.adminProfile && typeof req.body.adminProfile === "object" ? (req.body.adminProfile as Record<string, unknown>) : null;
    let addedAccounts = 0;
    let restoredWorkspaces = 0;
    let updatedAdminProfile = false;

    for (const rawItem of incomingList) {
      if (!rawItem || typeof rawItem !== "object") continue;
      const item = rawItem as Record<string, unknown>;
      const id = String(item.id || "").trim();
      const username = String(item.username || "").trim().toLowerCase();
      if (!id || !username || isSuperAdminReservedUsername(username) || id === "legacy-super-admin") continue;
      if (workspaceStore.accounts.some((a) => a.id === id || a.username === username)) continue;
      const rawPass = typeof item.plainPassword === "string" && item.plainPassword.length >= 6 ? item.plainPassword : "";
      const rawLegacyHash = typeof item.password === "string" && item.password.trim() ? item.password.trim() : "";
      const rawRole = String(item.role || "user").trim();
      const role = rawRole === "admin" || rawRole === "staff" ? rawRole : "user";
      const userNum = Number(item.userNumber) || workspaceStore.nextUserId++;
      if (userNum >= workspaceStore.nextUserId) workspaceStore.nextUserId = userNum + 1;
      const restored: ServerAccount = {
        id,
        userNumber: userNum,
        name: String(item.name || username).slice(0, 80),
        username,
        email: String(item.email || "").trim().toLowerCase(),
        phone: String(item.phone || "").trim(),
        passwordHash: rawPass ? hashServerPass(rawPass) : "",
        legacyPassHash: !rawPass && rawLegacyHash ? rawLegacyHash : undefined,
        role,
        explicitAdminRole: role === "admin" ? Boolean(item.explicitAdminRole ?? true) : false,
        ownerAccountId: typeof item.ownerAccountId === "string" && item.ownerAccountId.trim() ? item.ownerAccountId.trim() : undefined,
        createdByAccountId: claims.id,
        plan: String(item.plan || "Trial"),
        expiryDate: String(item.expiryDate || ""),
        subscriptionBypass: Boolean(item.subscriptionBypass),
        status: String(item.status || "active"),
        lastLogin: String(item.lastLogin || ""),
        loginCount: Number(item.loginCount) || 0,
        updatedAt: Number(item.updatedAt) || Date.now(),
        permissions: (item.permissions || item.perms) && typeof (item.permissions || item.perms) === "object"
          ? ((item.permissions || item.perms) as Record<string, unknown>)
          : undefined,
        referralCode: typeof item.referralCode === "string" && item.referralCode.trim()
          ? item.referralCode.trim().toUpperCase()
          : generateReferralCode(userNum, username),
      };
      workspaceStore.accounts.push(restored);
      addedAccounts += 1;
    }

    for (const [uidKey, uDb] of Object.entries(incomingDbs)) {
      if (!uidKey || !uDb || typeof uDb !== "object") continue;
      const acc = workspaceStore.accounts.find((a) => a.id === uidKey);
      if (!acc) continue;
      const wKey = acc.ownerAccountId ? `tenant:${acc.ownerAccountId}` : `tenant:${acc.id}`;
      if (!workspaceStore.workspaces[wKey]) {
        workspaceStore.workspaces[wKey] = {
          ...(uDb as Record<string, unknown>),
          _serverUpdatedAt: Date.now(),
          _updatedBy: claims.username,
        };
        restoredWorkspaces += 1;
      }
    }

    if (incomingAdminProf) {
      const incUname = String(incomingAdminProf.username || "").trim().toLowerCase();
      if (
        getSuperAdminUsername() === "admin"
        && /^[a-z0-9._-]{3,40}$/.test(incUname)
        && incUname !== "admin"
        && !workspaceStore.accounts.some((a) => a.username === incUname)
      ) {
        workspaceStore.adminUsername = incUname;
        updatedAdminProfile = true;
      }
      const incEmail = String(incomingAdminProf.email || "").trim().toLowerCase();
      const incPhone = String(incomingAdminProf.phone || "").trim();
      const incName = String(incomingAdminProf.name || "").trim().slice(0, 80);
      const curEmail = String(workspaceStore.adminProfile?.email || "").trim().toLowerCase();
      const curPhone = String(workspaceStore.adminProfile?.phone || "").trim();
      if ((!curEmail || curEmail === "admin@example.com") && incEmail && incEmail !== "admin@example.com" && incEmail.includes("@")) {
        workspaceStore.adminProfile = { ...workspaceStore.adminProfile, email: incEmail };
        updatedAdminProfile = true;
      }
      if ((!curPhone || curPhone === "01700000000") && incPhone && incPhone !== "01700000000") {
        workspaceStore.adminProfile = { ...workspaceStore.adminProfile, phone: incPhone };
        updatedAdminProfile = true;
      }
      if (incName && (!workspaceStore.adminProfile?.name || workspaceStore.adminProfile.name === "Super Admin")) {
        workspaceStore.adminProfile = { ...workspaceStore.adminProfile, name: incName };
        updatedAdminProfile = true;
      }
    }

    if (addedAccounts > 0 || restoredWorkspaces > 0 || updatedAdminProfile) {
      persistWorkspaceStore();
    }
    res.json({
      ok: true,
      addedAccounts,
      restoredWorkspaces,
      updatedAdminProfile,
      accounts: workspaceStore.accounts.map(sanitizeAccountForClient),
    });
  });

  // 2-Part Agency Sub-Account Management (Tenant Owners & Agency Sub-Admins + Master Office Admins)
  function resolveSubAccountScope(claims: AuthSessionClaims) {
    const isSuper = claims.role === "super_admin" || claims.id === "legacy-super-admin";
    const caller = isSuper ? null : workspaceStore.accounts.find((a) => a.id === claims.id);
    if (isSuper) {
      return { mode: "master" as const, canManageAdmins: true, canManageStaff: true, ownerId: "", ownerAcc: null };
    }
    if (!caller) return null;
    if (!caller.ownerAccountId && caller.role === "admin") {
      return { mode: "master" as const, canManageAdmins: false, canManageStaff: true, ownerId: "", ownerAcc: null, caller };
    }
    if (!caller.ownerAccountId && caller.role === "user") {
      return { mode: "tenant" as const, canManageAdmins: true, canManageStaff: true, ownerId: caller.id, ownerAcc: caller, caller };
    }
    if (caller.ownerAccountId && caller.role === "admin") {
      const ownerAcc = workspaceStore.accounts.find((a) => a.id === caller.ownerAccountId);
      if (!ownerAcc) return null;
      return { mode: "tenant" as const, canManageAdmins: false, canManageStaff: true, ownerId: caller.ownerAccountId, ownerAcc, caller };
    }
    return null;
  }

  app.get("/api/agency/subaccounts", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "অনুমতি নেই।", "Unauthorized.") });
      return;
    }
    const activeCheck = verifyActiveServerAccount(claims, lang);
    if (!activeCheck.ok) {
      res.status(activeCheck.status).json(activeCheck);
      return;
    }
    const scope = resolveSubAccountScope(claims);
    if (!scope) {
      res.status(403).json({ error: tSrv(lang, "শুধুমাত্র এজেন্সি মালিক বা অ্যাডমিন সাব-অ্যাকাউন্ট দেখতে পারবেন।", "Only agency owners or admins can view sub-accounts.") });
      return;
    }
    const subAccounts = scope.mode === "master"
      ? workspaceStore.accounts.filter((a) => !a.ownerAccountId && (a.role === "admin" || a.role === "staff")).map(sanitizeAccountForClient)
      : workspaceStore.accounts.filter((a) => a.ownerAccountId === scope.ownerId).map(sanitizeAccountForClient);
    const wKey = scope.mode === "master" ? "master" : `acc_${scope.ownerId}`;
    const ws = (workspaceStore.workspaces[wKey] || {}) as Record<string, unknown>;
    const logs = Array.isArray(ws.activityLogs) ? ws.activityLogs : [];
    res.json({
      ok: true,
      scope: {
        mode: scope.mode,
        ownerId: scope.ownerId,
        canManageAdmins: scope.canManageAdmins,
        canManageStaff: scope.canManageStaff,
      },
      subAccounts,
      recentLogs: logs.slice(0, 120),
    });
  });

  app.post("/api/agency/subaccounts/upsert", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "অনুমতি নেই।", "Unauthorized.") });
      return;
    }
    const activeCheck = verifyActiveServerAccount(claims, lang);
    if (!activeCheck.ok) {
      res.status(activeCheck.status).json(activeCheck);
      return;
    }
    const scope = resolveSubAccountScope(claims);
    if (!scope) {
      res.status(403).json({ error: tSrv(lang, "সাব-অ্যাকাউন্ট পরিচালনার অনুমতি নেই।", "You do not have permission to manage sub-accounts.") });
      return;
    }
    const body = (req.body?.subAccount || req.body?.account || req.body || {}) as Record<string, unknown>;
    const id = String(body.id || "").trim() || `sub_${Date.now().toString(36)}_${crypto.randomBytes(2).toString("hex")}`;
    const existing = workspaceStore.accounts.find((a) => a.id === id);
    if (existing) {
      if (scope.mode === "tenant") {
        if (existing.ownerAccountId !== scope.ownerId) {
          res.status(403).json({ error: tSrv(lang, "অন্য এজেন্সির সাব-অ্যাকাউন্ট এডিট করার অনুমতি নেই।", "Cannot modify another agency's sub-account.") });
          return;
        }
        if (existing.role === "admin" && !scope.canManageAdmins) {
          res.status(403).json({ error: tSrv(lang, "সাব-অ্যাডমিন কেবল এজেন্সি মালিক পরিবর্তন করতে পারবেন।", "Only the agency owner can modify a sub-admin.") });
          return;
        }
      } else {
        if (existing.ownerAccountId || existing.role === "user" || existing.role === "super_admin") {
          res.status(403).json({ error: tSrv(lang, "এই অ্যাকাউন্টটি এই অংশে এডিটযোগ্য নয়।", "Target account is outside office team scope.") });
          return;
        }
        if (existing.role === "admin" && !scope.canManageAdmins) {
          res.status(403).json({ error: tSrv(lang, "মাস্টার অ্যাডমিন কেবল সুপার অ্যাডমিন পরিবর্তন করতে পারবেন।", "Only Super Admin can edit Master Admins.") });
          return;
        }
      }
    }

    const reqRole = String(body.role || existing?.role || "staff").trim();
    const targetRole = reqRole === "admin" && scope.canManageAdmins ? "admin" : "staff";
    if (reqRole === "admin" && !scope.canManageAdmins) {
      res.status(403).json({ error: tSrv(lang, "নতুন Admin শুধু মূল মালিক নিয়োগ দিতে পারবেন (আপনি Staff যোগ করতে পারেন)।", "Only the owner can appoint an Admin; you can create Staff accounts.") });
      return;
    }

    const username = String(body.username || existing?.username || "").trim().toLowerCase();
    if (!/^[a-z0-9._-]{3,40}$/.test(username) || isSuperAdminReservedUsername(username)) {
      res.status(400).json({ error: tSrv(lang, "সঠিক ইউজারনেম দিন (কমপক্ষে ৩ অক্ষর: a-z, 0-9, ._-)", "Enter a valid username (3+ chars: a-z, 0-9, ._-)") });
      return;
    }
    if (workspaceStore.accounts.some((a) => a.id !== id && a.username.toLowerCase() === username)) {
      res.status(409).json({ error: tSrv(lang, "এই ইউজারনেম ইতিমধ্যেই ব্যবহৃত হচ্ছে — অন্য একটি দিন।", "This username is already taken.") });
      return;
    }
    const name = String(body.name || existing?.name || "").trim().slice(0, 80);
    if (!name) {
      res.status(400).json({ error: tSrv(lang, "পূর্ণ নাম লিখুন।", "Full name is required.") });
      return;
    }
    const rawPass = typeof body.plainPassword === "string" ? body.plainPassword.trim() : "";
    if (!existing && rawPass.length < 6) {
      res.status(400).json({ error: tSrv(lang, "নতুন সাব-অ্যাকাউন্টের জন্য কমপক্ষে ৬ অক্ষরের পাসওয়ার্ড দিন।", "Password must be at least 6 characters for a new sub-account.") });
      return;
    }
    if (rawPass && rawPass.length < 6) {
      res.status(400).json({ error: tSrv(lang, "পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।", "Password must be at least 6 characters.") });
      return;
    }

    const rawPerms = (body.perms || body.permissions || existing?.permissions || {}) as Record<string, unknown>;
    const hiddenTabs = Array.isArray(rawPerms.hiddenTabs)
      ? rawPerms.hiddenTabs.map((t) => String(t || "").trim()).filter(Boolean).slice(0, 25)
      : [];
    const safePerms = {
      canDelete: targetRole === "admin" ? (rawPerms.canDelete !== undefined ? Boolean(rawPerms.canDelete) : true) : Boolean(rawPerms.canDelete),
      canEdit: targetRole === "admin" ? true : rawPerms.canEdit !== false,
      canPayments: targetRole === "admin" ? true : rawPerms.canPayments !== false,
      canExpenses: targetRole === "admin" ? true : rawPerms.canExpenses !== false,
      hiddenTabs,
    };
    const nextStatus = String(body.status || existing?.status || "active") === "suspended" ? "suspended" : "active";
    const numId = existing?.userNumber || workspaceStore.nextUserId++;

    const record: ServerAccount = {
      id,
      userNumber: numId,
      name,
      username,
      email: String(body.email ?? existing?.email ?? "").trim().toLowerCase(),
      phone: String(body.phone ?? existing?.phone ?? "").trim(),
      passwordHash: rawPass ? hashServerPass(rawPass) : existing!.passwordHash,
      role: targetRole,
      explicitAdminRole: targetRole === "admin",
      ownerAccountId: scope.mode === "tenant" ? scope.ownerId : undefined,
      createdByAccountId: existing?.createdByAccountId || claims.id,
      plan: scope.mode === "tenant" ? (scope.ownerAcc?.plan || "Trial") : "Lifetime",
      expiryDate: scope.mode === "tenant" ? (scope.ownerAcc?.expiryDate || "") : "",
      subscriptionBypass: scope.mode === "tenant" ? Boolean(scope.ownerAcc?.subscriptionBypass) : true,
      status: nextStatus,
      lastLogin: existing?.lastLogin || "Never",
      loginCount: existing?.loginCount || 0,
      updatedAt: Date.now(),
      permissions: safePerms,
      referralCode: existing?.referralCode || generateReferralCode(numId, username),
      twoFactor: existing?.twoFactor,
    };

    if (existing) {
      Object.assign(existing, record);
    } else {
      workspaceStore.accounts.push(record);
    }
    (workspaceStore.rememberSessions || []).forEach((s) => {
      if (s.userId === record.id) {
        s.role = record.role;
        s.username = record.username;
      }
    });
    if (record.status !== "active") {
      revokeUserRememberSessions({ userId: record.id });
    }
    persistWorkspaceStore();
    res.json({ ok: true, subAccount: sanitizeAccountForClient(record) });
  });

  app.post("/api/agency/subaccounts/delete", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "অনুমতি নেই।", "Unauthorized.") });
      return;
    }
    const activeCheck = verifyActiveServerAccount(claims, lang);
    if (!activeCheck.ok) {
      res.status(activeCheck.status).json(activeCheck);
      return;
    }
    const scope = resolveSubAccountScope(claims);
    if (!scope) {
      res.status(403).json({ error: tSrv(lang, "অনুমতি নেই।", "Forbidden.") });
      return;
    }
    const id = String(req.body?.id || "").trim();
    if (!id || id === claims.id) {
      res.status(400).json({ error: tSrv(lang, "সঠিক সাব-অ্যাকাউন্ট নির্বাচন করুন।", "Select a valid sub-account.") });
      return;
    }
    const target = workspaceStore.accounts.find((a) => a.id === id);
    if (!target) {
      res.status(404).json({ error: tSrv(lang, "সাব-অ্যাকাউন্ট পাওয়া যায়নি।", "Sub-account not found.") });
      return;
    }
    if (scope.mode === "tenant") {
      if (target.ownerAccountId !== scope.ownerId || (target.role === "admin" && !scope.canManageAdmins)) {
        res.status(403).json({ error: tSrv(lang, "এই সাব-অ্যাকাউন্ট ডিলিট করার অনুমতি নেই।", "Permission denied to delete this sub-account.") });
        return;
      }
    } else {
      if (target.ownerAccountId || target.role === "user" || target.role === "super_admin" || (target.role === "admin" && !scope.canManageAdmins)) {
        res.status(403).json({ error: tSrv(lang, "এই অ্যাকাউন্ট ডিলিট করার অনুমতি নেই।", "Permission denied.") });
        return;
      }
    }
    workspaceStore.accounts = workspaceStore.accounts.filter((a) => a.id !== id);
    revokeUserRememberSessions({ userId: id });
    communityStore.moderation.revokedUsers[target.username.toLowerCase()] = Date.now();
    persistCommunityStore();
    persistWorkspaceStore();
    res.json({ ok: true });
  });

  app.post("/api/agency/subaccounts/revoke-session", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "অনুমতি নেই।", "Unauthorized.") });
      return;
    }
    const activeCheck = verifyActiveServerAccount(claims, lang);
    if (!activeCheck.ok) {
      res.status(activeCheck.status).json(activeCheck);
      return;
    }
    const scope = resolveSubAccountScope(claims);
    if (!scope) {
      res.status(403).json({ error: tSrv(lang, "অনুমতি নেই।", "Forbidden.") });
      return;
    }
    const id = String(req.body?.id || "").trim();
    const target = workspaceStore.accounts.find((a) => a.id === id);
    if (!target) {
      res.status(404).json({ error: tSrv(lang, "অ্যাকাউন্ট পাওয়া যায়নি।", "Account not found.") });
      return;
    }
    const inScope = scope.mode === "tenant"
      ? target.ownerAccountId === scope.ownerId
      : (!target.ownerAccountId && (target.role === "staff" || (target.role === "admin" && scope.canManageAdmins)));
    if (!inScope) {
      res.status(403).json({ error: tSrv(lang, "অনুমতি নেই।", "Forbidden.") });
      return;
    }
    revokeUserRememberSessions({ userId: target.id });
    communityStore.moderation.revokedUsers[target.username.toLowerCase()] = Date.now();
    persistCommunityStore();
    broadcastTeamEvent({ type: "force_logout", username: target.username.toLowerCase(), reason: tSrv(lang, "মালিক বা অ্যাডমিন আপনার সেশন লগআউট করেছেন।", "Your session was signed out by your agency owner/admin.") });
    res.json({ ok: true });
  });

  app.post("/api/accounts/renewal-remind", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: tSrv(lang, "শুধু সুপার অ্যাডমিন রিনিউ রিমাইন্ডার পাঠাতে পারবেন।", "Only Super Admin can send renewal reminders.") });
      return;
    }
    const ids = Array.isArray(req.body?.userIds) ? req.body.userIds.map((x: unknown) => String(x || "")) : [];
    const customMsg = String(req.body?.message || "").trim().slice(0, 320);
    const targets = workspaceStore.accounts.filter((a) => ids.includes(a.id));
    if (!targets.length) {
      res.status(400).json({ error: tSrv(lang, "কমপক্ষে ১ জন ইউজার নির্বাচন করুন।", "Select at least 1 user.") });
      return;
    }
    const now = Date.now(), time = fmtSrvTime("en", now);
    const payHint = [
      workspaceStore.subscriptionConfig.bkash ? `bKash: ${workspaceStore.subscriptionConfig.bkash}` : "",
      workspaceStore.subscriptionConfig.nagad ? `Nagad: ${workspaceStore.subscriptionConfig.nagad}` : "",
      workspaceStore.subscriptionConfig.payInfo || "",
    ].filter(Boolean).join(" | ");
    targets.forEach((a) => {
      const msg = customMsg || tSrv(
        lang,
        `প্রিয় ${a.name}, আপনার সাবস্ক্রিপশন (${a.plan || "Trial"} · মেয়াদ: ${a.expiryDate || "—"}) শীঘ্রই শেষ হচ্ছে বা শেষ হয়েছে। নিরবচ্ছিন্ন সেবার জন্য এখনই প্ল্যান রিনিউ করুন।${payHint ? ` পেমেন্ট: ${payHint}` : ""}`,
        `Hello ${a.name}, your subscription (${a.plan || "Trial"} · Expiry: ${a.expiryDate || "—"}) is expiring or expired. Please renew to continue uninterrupted access.${payHint ? ` Pay: ${payHint}` : ""}`
      );
      communityStore.notifications.unshift({
        id: `ren_${now.toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
        toUsername: a.username.toLowerCase(),
        kind: "renewal_alert",
        text: msg.slice(0, 220),
        fromName: claims.name || "Super Admin",
        fromUsername: claims.username || "admin",
        read: false,
        ts: now,
        time,
      });
      communityStore.dms.unshift({
        id: `dm_${now.toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
        fromUsername: claims.username || "admin",
        fromName: claims.name || "Super Admin",
        fromRole: "super_admin",
        toUsername: a.username.toLowerCase(),
        toName: a.name,
        text: `💎 ${msg}`,
        read: false,
        ts: now,
        time,
      });
    });
    communityStore.notifications = communityStore.notifications.slice(0, 250);
    communityStore.dms = communityStore.dms.slice(0, 400);
    persistCommunityStore();
    broadcastCommunity();
    broadcastTeamEvent({ type: "renewal_reminder_batch", usernames: targets.map((t) => t.username) });
    res.json({ ok: true, sentCount: targets.length });
  });

  app.get("/api/superadmin/usage", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: tSrv(lang, "শুধু সুপার অ্যাডমিন ইউজার ডেটা মনিটর দেখতে পারবেন।", "Only Super Admin can view workspace usage monitor.") });
      return;
    }
    const masterDb = (workspaceStore.workspaces["master"] || {}) as Record<string, unknown>;
    const masterBytes = Buffer.byteLength(JSON.stringify(masterDb || {}), "utf8");
    const rows = workspaceStore.accounts.map((a) => {
      const isSharedMaster = !a.ownerAccountId && (a.role === "staff" || a.role === "admin" || a.role === "super_admin");
      const wKey = isSharedMaster ? "master" : `acc_${a.ownerAccountId || a.id}`;
      const ws = (isSharedMaster ? masterDb : (workspaceStore.workspaces[wKey] || {})) as Record<string, unknown>;
      const bytes = isSharedMaster || a.ownerAccountId ? 0 : Buffer.byteLength(JSON.stringify(ws || {}), "utf8");
      const arrLen = (k: string) => (Array.isArray(ws[k]) ? (ws[k] as unknown[]).length : 0);
      const owner = a.ownerAccountId ? workspaceStore.accounts.find((x) => x.id === a.ownerAccountId) : null;
      return {
        id: a.id,
        userNumber: a.userNumber,
        name: a.name,
        username: a.username,
        role: a.role,
        ownerAccountId: a.ownerAccountId || "",
        ownerUsername: owner?.username || "",
        plan: owner ? (owner.plan || a.plan || "Trial") : (a.plan || "Trial"),
        expiryDate: owner ? (owner.expiryDate || "") : (a.expiryDate || ""),
        status: a.status,
        subscriptionBypass: Boolean(owner ? owner.subscriptionBypass : a.subscriptionBypass),
        sharedMaster: isSharedMaster,
        clients: arrLen("customers"),
        works: arrLen("works"),
        payments: arrLen("payments"),
        cards: arrLen("cards"),
        storageKb: Number((bytes / 1024).toFixed(1)),
        updatedAt: Number((ws._serverUpdatedAt as number) || a.updatedAt || 0),
      };
    });
    res.json({
      ok: true,
      master: {
        clients: Array.isArray(masterDb.customers) ? masterDb.customers.length : 0,
        works: Array.isArray(masterDb.works) ? masterDb.works.length : 0,
        payments: Array.isArray(masterDb.payments) ? masterDb.payments.length : 0,
        storageKb: Number((masterBytes / 1024).toFixed(1)),
      },
      users: rows,
    });
  });

  // Super Admin Real-Time SaaS Analytics & Retention Cohorts
  app.get("/api/superadmin/analytics", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: tSrv(lang, "শুধু সুপার অ্যাডমিন SaaS অ্যানালিটিক্স দেখতে পারবেন।", "Only Super Admin can view SaaS analytics.") });
      return;
    }
    const now = Date.now();
    const todayS = new Date(now).toISOString().slice(0, 10);
    const msDay = 86400000;
    const masterDb = (workspaceStore.workspaces["master"] || {}) as Record<string, unknown>;
    const nonSuper = workspaceStore.accounts.filter((a) => !a.ownerAccountId && a.role !== "super_admin" && a.username !== "admin");
    const subAccountsTotal = workspaceStore.accounts.filter((a) => Boolean(a.ownerAccountId)).length;
    const lastSeenMap = new Map<string, number>();
    workspaceStore.accounts.forEach((a) => {
      const parsedLogin = a.lastLogin && a.lastLogin !== "Pending Approval" ? Date.parse(a.lastLogin) : 0;
      const best = Math.max(Number.isFinite(parsedLogin) ? parsedLogin : 0, Number(a.updatedAt || 0));
      if (best > 0) lastSeenMap.set(a.id, best);
    });
    (communityStore.moderation?.loginAudit || []).forEach((l) => {
      const acc = workspaceStore.accounts.find((a) => a.username.toLowerCase() === String(l.username || "").toLowerCase());
      if (acc && l.ts > (lastSeenMap.get(acc.id) || 0)) lastSeenMap.set(acc.id, l.ts);
    });
    (workspaceStore.rememberSessions || []).forEach((s) => {
      if (s.userId && s.createdAt > (lastSeenMap.get(s.userId) || 0)) lastSeenMap.set(s.userId, s.createdAt);
    });

    const approvedReqs = (workspaceStore.subscriptionRequests || []).filter((r) => r.status === "approved" && Number(r.price) > 0);
    const paidUserIds = new Set(approvedReqs.map((r) => r.userId));
    const totalRevenue = approvedReqs.reduce((s, r) => s + (Number(r.price) || 0), 0);
    const ymNow = todayS.slice(0, 7);
    const monthRevenue = approvedReqs
      .filter((r) => new Date(r.createdAt || 0).toISOString().slice(0, 7) === ymNow)
      .reduce((s, r) => s + (Number(r.price) || 0), 0);

    let activeToday = 0;
    let active7d = 0;
    let paidUsers = 0;
    let trialUsers = 0;
    let bypassUsers = 0;
    let expiredUsers = 0;

    const cohortExpiring3d: Array<Record<string, unknown>> = [];
    const cohortInactive14d: Array<Record<string, unknown>> = [];
    const cohortPowerUsers: Array<Record<string, unknown>> = [];
    const cohortTrialActive: Array<Record<string, unknown>> = [];

    nonSuper.forEach((a) => {
      const isShared = !a.ownerAccountId && (a.role === "staff" || a.role === "admin");
      const ws = (isShared ? masterDb : (workspaceStore.workspaces[`acc_${a.ownerAccountId || a.id}`] || {})) as Record<string, unknown>;
      const worksCount = Array.isArray(ws.works) ? ws.works.length : 0;
      const clientsCount = Array.isArray(ws.customers) ? ws.customers.length : 0;
      const paymentsCount = Array.isArray(ws.payments) ? ws.payments.length : 0;
      const wsUpdated = Number((ws._serverUpdatedAt as number) || 0);
      const lastActive = Math.max(lastSeenMap.get(a.id) || 0, wsUpdated, a.updatedAt || 0);
      const daysIdle = Math.floor((now - lastActive) / msDay);
      if (daysIdle <= 0 || new Date(lastActive).toISOString().slice(0, 10) === todayS) activeToday++;
      if (daysIdle <= 7) active7d++;

      const plan = String(a.plan || "Trial");
      const expStr = String(a.expiryDate || "").trim();
      let daysLeft: number | null = null;
      if (expStr && /^\d{4}-\d{2}-\d{2}$/.test(expStr) && plan !== "Lifetime") {
        daysLeft = Math.ceil((new Date(`${expStr}T23:59:59`).getTime() - now) / msDay);
      }
      const isExpired = a.status !== "suspended" && !a.subscriptionBypass && daysLeft !== null && daysLeft < 0;
      if (a.subscriptionBypass) bypassUsers++;
      else if (isExpired) expiredUsers++;
      else if (plan === "Trial") trialUsers++;
      else paidUsers++;

      const entry = {
        id: a.id,
        userNumber: a.userNumber,
        name: a.name,
        username: a.username,
        phone: a.phone || "",
        email: a.email || "",
        role: a.role,
        plan,
        expiryDate: expStr,
        daysLeft,
        daysIdle,
        lastActive,
        worksCount,
        clientsCount,
        paymentsCount,
      };
      if (!a.subscriptionBypass && a.status === "active" && daysLeft !== null && daysLeft >= 0 && daysLeft <= 3) {
        cohortExpiring3d.push(entry);
      }
      if (a.status === "active" && daysIdle >= 14) {
        cohortInactive14d.push(entry);
      }
      if (a.status === "active" && (worksCount >= 5 || clientsCount >= 3 || paidUserIds.has(a.id))) {
        cohortPowerUsers.push(entry);
      }
      if (a.status === "active" && !a.subscriptionBypass && plan === "Trial" && !isExpired) {
        cohortTrialActive.push(entry);
      }
    });

    cohortExpiring3d.sort((a, b) => Number(a.daysLeft ?? 99) - Number(b.daysLeft ?? 99));
    cohortInactive14d.sort((a, b) => Number(b.daysIdle || 0) - Number(a.daysIdle || 0));
    cohortPowerUsers.sort((a, b) => Number(b.worksCount || 0) - Number(a.worksCount || 0));

    const trialTotalBase = Math.max(1, nonSuper.length);
    const trialToPaidPct = Math.round((paidUserIds.size / trialTotalBase) * 100);
    const arpu = paidUserIds.size > 0 ? Math.round(totalRevenue / paidUserIds.size) : 0;

    res.json({
      ok: true,
      summary: {
        totalUsers: nonSuper.length,
        subAccountsTotal,
        activeToday,
        active7d,
        paidUsers,
        trialUsers,
        bypassUsers,
        expiredUsers,
        expiringSoon3d: cohortExpiring3d.length,
        inactive14d: cohortInactive14d.length,
        powerUsersCount: cohortPowerUsers.length,
        trialToPaidPct,
        arpu,
        totalRevenue,
        monthRevenue,
        emailConfigured: isEmailVerificationConfigured(),
      },
      cohorts: {
        expiring3d: cohortExpiring3d,
        inactive14d: cohortInactive14d,
        powerUsers: cohortPowerUsers.slice(0, 40),
        trialActive: cohortTrialActive,
      },
    });
  });

  // Super Admin Targeted Broadcast (In-App Notification + DM + Optional Email)
  app.post("/api/superadmin/targeted-broadcast", async (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: tSrv(lang, "শুধু সুপার অ্যাডমিন টার্গেটেড ব্রডকাস্ট পাঠাতে পারবেন।", "Only Super Admin can send targeted broadcasts.") });
      return;
    }
    const cohort = String(req.body?.cohort || "expiring3d").trim();
    const title = String(req.body?.title || "Ads Hisab Pro Update").trim().slice(0, 120);
    const message = String(req.body?.message || "").trim().slice(0, 1200);
    const sendEmail = Boolean(req.body?.sendEmail);
    const customIds = Array.isArray(req.body?.userIds) ? new Set(req.body.userIds.map((x: unknown) => String(x))) : null;
    if (!message) {
      res.status(400).json({ error: tSrv(lang, "ব্রডকাস্ট মেসেজ লিখুন।", "Broadcast message is required.") });
      return;
    }

    const now = Date.now();
    const msDay = 86400000;
    const masterDb = (workspaceStore.workspaces["master"] || {}) as Record<string, unknown>;
    const nonSuper = workspaceStore.accounts.filter((a) => !a.ownerAccountId && a.role !== "super_admin" && a.username !== "admin" && a.status !== "suspended");
    const targets = nonSuper.filter((a) => {
      if (customIds && customIds.size > 0) return customIds.has(a.id);
      const isShared = !a.ownerAccountId && (a.role === "staff" || a.role === "admin");
      const ws = (isShared ? masterDb : (workspaceStore.workspaces[`acc_${a.ownerAccountId || a.id}`] || {})) as Record<string, unknown>;
      const worksCount = Array.isArray(ws.works) ? ws.works.length : 0;
      const parsedLogin = a.lastLogin && a.lastLogin !== "Pending Approval" ? Date.parse(a.lastLogin) : 0;
      const lastActive = Math.max(Number.isFinite(parsedLogin) ? parsedLogin : 0, Number((ws._serverUpdatedAt as number) || 0), Number(a.updatedAt || 0));
      const daysIdle = Math.floor((now - lastActive) / msDay);
      const expStr = String(a.expiryDate || "").trim();
      const daysLeft = expStr && /^\d{4}-\d{2}-\d{2}$/.test(expStr) && a.plan !== "Lifetime"
        ? Math.ceil((new Date(`${expStr}T23:59:59`).getTime() - now) / msDay)
        : null;
      if (cohort === "expiring3d") return !a.subscriptionBypass && daysLeft !== null && daysLeft >= 0 && daysLeft <= 3;
      if (cohort === "inactive14d") return daysIdle >= 14;
      if (cohort === "trial") return !a.subscriptionBypass && (a.plan || "Trial") === "Trial" && (daysLeft === null || daysLeft >= 0);
      if (cohort === "power_users") return worksCount >= 5;
      if (cohort === "expired") return !a.subscriptionBypass && daysLeft !== null && daysLeft < 0;
      return true;
    });

    if (!targets.length) {
      res.status(404).json({ error: tSrv(lang, "নির্বাচিত সেগমেন্টে কোনো ইউজার পাওয়া যায়নি।", "No matching users found in selected segment.") });
      return;
    }

    const time = fmtSrvTime("en", now);
    const fullText = title ? `${title}: ${message}` : message;
    targets.forEach((a) => {
      communityStore.notifications.unshift({
        id: `tbc_n_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        toUsername: a.username.toLowerCase(),
        kind: "subscription_request",
        text: `📣 ${fullText.slice(0, 175)}`,
        fromName: claims.name || "Super Admin",
        fromUsername: claims.username || "admin",
        read: false,
        ts: now,
        time,
      });
      communityStore.dms.unshift({
        id: `tbc_dm_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        fromUsername: claims.username || "admin",
        fromName: claims.name || "Super Admin",
        fromRole: "super_admin",
        toUsername: a.username.toLowerCase(),
        toName: a.name,
        text: `📣 *${title}*\n${message}`,
        read: false,
        ts: now,
        time,
      });
    });
    communityStore.notifications = communityStore.notifications.slice(0, 250);
    communityStore.dms = communityStore.dms.slice(0, 400);
    persistCommunityStore();
    broadcastCommunity();
    broadcastTeamEvent({ type: "targeted_broadcast", cohort, usernames: targets.map((t) => t.username) });
    void sendPushToTargets(
      { usernames: targets.map((t) => t.username) },
      { title: `📣 ${title}`, body: message.slice(0, 180), tag: `tbc-${now}` }
    );

    let emailedCount = 0;
    let emailError = "";
    if (sendEmail && isEmailVerificationConfigured()) {
      const safeTitle = title.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      const safeMsg = message.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br>");
      for (const a of targets.slice(0, 25)) {
        const em = String(a.email || "").trim();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) continue;
        const mailRes = await sendServerEmail({
          toEmail: em,
          subject: title,
          textBody: `${title}\n\n${message}`,
          html: `<div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;padding:22px;border:1px solid #e2e8f0;border-radius:14px;background:#fff"><h2 style="margin:0 0 10px;color:#1e293b">${safeTitle}</h2><p style="color:#334155;font-size:14px;line-height:1.6">${safeMsg}</p></div>`,
          lang,
        });
        if (mailRes.ok) emailedCount++;
        else if (!emailError) emailError = mailRes.error || "";
      }
    }

    res.json({ ok: true, sentCount: targets.length, emailedCount, emailError });
  });

  // 1) User Workspace Inspector & Single-User Backup/Restore
  app.get("/api/superadmin/user-workspace/:userId", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: tSrv(lang, "শুধু সুপার অ্যাডমিন ইউজার ডেটা ইনস্পেক্ট করতে পারবেন।", "Only Super Admin can inspect user workspaces.") });
      return;
    }
    const userId = String(req.params.userId || "").trim();
    const acc = userId === "master" || userId === "legacy-super-admin"
      ? null
      : workspaceStore.accounts.find((a) => a.id === userId);
    if (userId !== "master" && userId !== "legacy-super-admin" && !acc) {
      res.status(404).json({ error: tSrv(lang, "ইউজার পাওয়া যায়নি।", "User not found.") });
      return;
    }
    const isShared = !acc || (!acc.ownerAccountId && (acc.role === "staff" || acc.role === "admin" || acc.role === "super_admin"));
    const rootTenantId = acc ? (acc.ownerAccountId || acc.id) : "master";
    const ownerAcc = acc?.ownerAccountId ? workspaceStore.accounts.find((a) => a.id === acc.ownerAccountId) : (acc && !isShared ? acc : null);
    const wKey = isShared ? "master" : `acc_${rootTenantId}`;
    const ws = (workspaceStore.workspaces[wKey] || {}) as Record<string, unknown>;
    const rawStr = JSON.stringify(ws || {});
    const customers = Array.isArray(ws.customers) ? (ws.customers as Record<string, unknown>[]) : [];
    const works = Array.isArray(ws.works) ? (ws.works as Record<string, unknown>[]) : [];
    const payments = Array.isArray(ws.payments) ? (ws.payments as Record<string, unknown>[]) : [];
    const cards = Array.isArray(ws.cards) ? (ws.cards as Record<string, unknown>[]) : [];
    const expenses = Array.isArray(ws.expenses) ? (ws.expenses as Record<string, unknown>[]) : [];
    const activityLogs = Array.isArray(ws.activityLogs) ? (ws.activityLogs as Record<string, unknown>[]) : [];
    const subAccounts = isShared
      ? workspaceStore.accounts.filter((a) => !a.ownerAccountId && (a.role === "admin" || a.role === "staff")).map(sanitizeAccountForClient)
      : workspaceStore.accounts.filter((a) => a.ownerAccountId === rootTenantId).map(sanitizeAccountForClient);
    const totalUsd = works.reduce((s, w) => s + (Number(w.actualDollar) || 0), 0);
    const totalPaid = payments.filter((p) => p.approvalStatus !== "pending" && p.type !== "refund").reduce((s, p) => s + (Number(p.amount) || 0), 0);
    res.json({
      ok: true,
      workspaceKey: wKey,
      sharedMaster: isShared,
      storageKb: Number((Buffer.byteLength(rawStr, "utf8") / 1024).toFixed(1)),
      account: acc ? sanitizeAccountForClient(acc) : buildSuperAdminAccountPayload(),
      ownerAccount: ownerAcc ? sanitizeAccountForClient(ownerAcc) : null,
      subAccounts,
      summary: {
        agencyName: String((ws.agency as Record<string, unknown> | undefined)?.name || ""),
        clients: customers.length,
        works: works.length,
        payments: payments.length,
        cards: cards.length,
        expenses: expenses.length,
        subAccountsCount: subAccounts.length,
        totalUsd: Math.round(totalUsd * 100) / 100,
        totalPaid: Math.round(totalPaid * 100) / 100,
        topClients: customers.slice(0, 8).map((c) => ({ id: c.id, name: c.name, phone: c.phone || "", stage: c.stage || "Active" })),
        recentWorks: [...works].slice(-8).reverse().map((w) => ({ date: w.date || "", name: w.name || "", platform: w.platform || "Meta", dollar: Number(w.actualDollar || w.dollar || 0), status: w.status || "running", staffName: w.staffName || w.createdByName || "" })),
        recentLogs: activityLogs.slice(0, 25),
      },
      db: ws,
    });
  });

  app.post("/api/superadmin/user-workspace/:userId/restore", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: tSrv(lang, "অনুমতি নেই।", "Forbidden.") });
      return;
    }
    const userId = String(req.params.userId || "").trim();
    const acc = workspaceStore.accounts.find((a) => a.id === userId);
    if (!acc && userId !== "master") {
      res.status(404).json({ error: tSrv(lang, "ইউজার পাওয়া যায়নি।", "User not found.") });
      return;
    }
    const incomingDb = req.body?.db;
    if (!incomingDb || typeof incomingDb !== "object") {
      res.status(400).json({ error: tSrv(lang, "সঠিক JSON ডেটা দিন।", "Provide a valid workspace db object.") });
      return;
    }
    const wKey = (!acc || (!acc.ownerAccountId && (acc.role === "staff" || acc.role === "admin" || acc.role === "super_admin"))) ? "master" : `acc_${acc.ownerAccountId || acc.id}`;
    workspaceStore.workspaces[wKey] = {
      ...(incomingDb as Record<string, unknown>),
      _serverUpdatedAt: Date.now(),
      _updatedBy: `superadmin_restore:${claims.username}`,
    };
    persistWorkspaceStore();
    res.json({ ok: true, workspaceKey: wKey });
  });

  // 2) Server System Health & Named Restore Snapshots
  function listSnapshotMeta() {
    try {
      if (!fs.existsSync(SNAPSHOTS_DIR)) return [];
      const files = fs.readdirSync(SNAPSHOTS_DIR).filter((f) => f.endsWith(".json"));
      const items = files.map((f) => {
        const full = path.resolve(SNAPSHOTS_DIR, f);
        if (!full.startsWith(SNAPSHOTS_DIR + path.sep)) return null;
        try {
          const st = fs.statSync(full);
          const parsed = JSON.parse(fs.readFileSync(full, "utf8")) as { id?: string; label?: string; createdBy?: string; ts?: number; time?: string; accountsCount?: number; workspacesCount?: number };
          return {
            id: String(parsed.id || f.replace(/\.json$/, "")),
            label: String(parsed.label || f.replace(/\.json$/, "")),
            createdBy: String(parsed.createdBy || "admin"),
            ts: Number(parsed.ts || st.mtimeMs),
            time: String(parsed.time || new Date(st.mtimeMs).toISOString().slice(0, 16).replace("T", " ")),
            sizeKb: Number((st.size / 1024).toFixed(1)),
            accountsCount: Number(parsed.accountsCount || 0),
            workspacesCount: Number(parsed.workspacesCount || 0),
          };
        } catch {
          return null;
        }
      }).filter((x): x is NonNullable<typeof x> => Boolean(x));
      return items.sort((a, b) => b.ts - a.ts);
    } catch {
      return [];
    }
  }

  app.get("/api/superadmin/system-health", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: tSrv(lang, "অনুমতি নেই।", "Forbidden.") });
      return;
    }
    const mem = process.memoryUsage();
    let wsKb = 0, cmKb = 0;
    try { if (fs.existsSync(WORKSPACE_FILE)) wsKb = Number((fs.statSync(WORKSPACE_FILE).size / 1024).toFixed(1)); } catch { /* ignore */ }
    try { if (fs.existsSync(COMMUNITY_FILE)) cmKb = Number((fs.statSync(COMMUNITY_FILE).size / 1024).toFixed(1)); } catch { /* ignore */ }
    const snaps = listSnapshotMeta();
    res.json({
      ok: true,
      uptimeSec: Math.round(process.uptime()),
      nodeVersion: process.version,
      rssMb: Number((mem.rss / 1048576).toFixed(1)),
      heapUsedMb: Number((mem.heapUsed / 1048576).toFixed(1)),
      heapTotalMb: Number((mem.heapTotal / 1048576).toFixed(1)),
      workspaceFileKb: wsKb,
      communityFileKb: cmKb,
      snapshotsCount: snaps.length,
      snapshotsTotalKb: Number(snaps.reduce((s, x) => s + x.sizeKb, 0).toFixed(1)),
      totalAccounts: workspaceStore.accounts.length + 1,
      activeWorkspaces: Object.keys(workspaceStore.workspaces || {}).length,
      liveSockets: getLiveSessionsSnapshot().length,
      totalWebhookLogs: (workspaceStore.webhookLogs || []).length,
      trustedIpsCount: (workspaceStore.trustedAdminIps || []).length,
      pkgVersion: cachedPkgVersion,
      buildHash: getAppBuildHash(),
      cloudPersistenceEnabled: Boolean(getValidatedFirebaseStoreEndpoint()),
      cloudEncrypted: Boolean(getCloudBackupPassphrase()),
      cloudLastSyncAt: cloudSyncState.lastSyncAt || 0,
      cloudLastHydratedAt: cloudSyncState.lastHydratedAt || 0,
      cloudLastError: cloudSyncState.lastError || "",
      serverTime: fmtSrvTime("en"),
    });
  });

  app.post("/api/superadmin/cloud-sync-now", async (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: tSrv(lang, "অনুমতি নেই।", "Forbidden.") });
      return;
    }
    const result = await pushStoresToFirebaseCloud(true);
    if (!result.ok) {
      res.status(result.skipped ? 400 : 502).json({
        error: result.reason || tSrv(lang, "ক্লাউড সিঙ্ক ব্যর্থ হয়েছে।", "Cloud sync failed."),
        cloudLastError: cloudSyncState.lastError,
      });
      return;
    }
    res.json({
      ok: true,
      syncedAt: result.syncedAt || Date.now(),
      cloudEncrypted: cloudSyncState.encrypted,
    });
  });

  app.get("/api/superadmin/snapshots", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: tSrv(lang, "অনুমতি নেই।", "Forbidden.") });
      return;
    }
    res.json({ ok: true, snapshots: listSnapshotMeta() });
  });

  app.post("/api/superadmin/snapshots", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: tSrv(lang, "অনুমতি নেই।", "Forbidden.") });
      return;
    }
    try {
      if (!fs.existsSync(SNAPSHOTS_DIR)) fs.mkdirSync(SNAPSHOTS_DIR, { recursive: true });
      const id = `snap_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
      const label = String(req.body?.label || `Restore Point ${todayUtcStr()}`).trim().slice(0, 80) || "Restore Point";
      const filePath = path.resolve(SNAPSHOTS_DIR, `${id}.json`);
      if (!filePath.startsWith(SNAPSHOTS_DIR + path.sep)) {
        res.status(400).json({ error: "Invalid snapshot path" });
        return;
      }
      const {
        adminPassHash: _p,
        adminPassEnvDigest: _d,
        adminTwoFactor: _t,
        sessionSigningSecret: _s,
        webhookSecret: _w,
        verificationChallenges: _vc,
        ...safeWorkspace
      } = workspaceStore;
      if (Array.isArray(safeWorkspace.accounts)) {
        safeWorkspace.accounts = safeWorkspace.accounts.map(({ twoFactor: _acc2fa, ...rest }) => rest);
      }
      const payload = {
        id,
        label,
        createdBy: claims.username,
        ts: Date.now(),
        time: fmtSrvTime("en"),
        accountsCount: workspaceStore.accounts.length,
        workspacesCount: Object.keys(workspaceStore.workspaces || {}).length,
        workspace: safeWorkspace,
      };
      fs.writeFileSync(filePath, JSON.stringify(payload), "utf8");
      const all = listSnapshotMeta();
      if (all.length > 15) {
        all.slice(15).forEach((old) => {
          if (/^[a-zA-Z0-9_-]{4,64}$/.test(old.id)) {
            const p = path.resolve(SNAPSHOTS_DIR, `${old.id}.json`);
            if (p.startsWith(SNAPSHOTS_DIR + path.sep)) {
              try { fs.unlinkSync(p); } catch { /* ignore */ }
            }
          }
        });
      }
      res.json({ ok: true, snapshot: listSnapshotMeta().find((x) => x.id === id) || null, snapshots: listSnapshotMeta() });
    } catch {
      res.status(500).json({ error: tSrv(lang, "স্ন্যাপশট সেভ ব্যর্থ।", "Failed to save snapshot.") });
    }
  });

  app.post("/api/superadmin/snapshots/:id/rollback", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: tSrv(lang, "অনুমতি নেই।", "Forbidden.") });
      return;
    }
    const id = String(req.params.id || "").trim();
    if (!/^[a-zA-Z0-9_-]{4,64}$/.test(id)) {
      res.status(400).json({ error: tSrv(lang, "সঠিক স্ন্যাপশট আইডি দিন।", "Invalid snapshot ID.") });
      return;
    }
    const filePath = path.resolve(SNAPSHOTS_DIR, `${id}.json`);
    if (!filePath.startsWith(SNAPSHOTS_DIR + path.sep) || !fs.existsSync(filePath)) {
      res.status(404).json({ error: tSrv(lang, "স্ন্যাপশট পাওয়া যায়নি।", "Snapshot not found.") });
      return;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as { label?: string; workspace?: Partial<WorkspaceStore> };
      const ws = parsed?.workspace;
      if (!ws || typeof ws !== "object") {
        res.status(400).json({ error: tSrv(lang, "স্ন্যাপশট ফাইলটি সঠিক নয়।", "Corrupt snapshot file.") });
        return;
      }
      if (Array.isArray(ws.accounts)) workspaceStore.accounts = ws.accounts;
      if (ws.workspaces && typeof ws.workspaces === "object") workspaceStore.workspaces = ws.workspaces;
      if (ws.superAdminMeta && typeof ws.superAdminMeta === "object") workspaceStore.superAdminMeta = ws.superAdminMeta;
      if (ws.globalRules && typeof ws.globalRules === "object") {
        const prevAdminSecret = String(workspaceStore.globalRules?.adminSecretPass || "").trim();
        const cleaned = stripSecretFieldsFromGlobalRules(ws.globalRules);
        if (prevAdminSecret) cleaned.adminSecretPass = prevAdminSecret;
        workspaceStore.globalRules = cleaned;
      }
      if (ws.subscriptionConfig) workspaceStore.subscriptionConfig = normalizeSubscriptionConfig(ws.subscriptionConfig);
      if (Array.isArray(ws.subscriptionRequests)) workspaceStore.subscriptionRequests = ws.subscriptionRequests;
      if (Array.isArray(ws.coupons)) workspaceStore.coupons = ws.coupons;
      if (Array.isArray(ws.announcements)) workspaceStore.announcements = ws.announcements;
      if (typeof ws.nextUserId === "number") workspaceStore.nextUserId = ws.nextUserId;
      persistWorkspaceStore();
      res.json({ ok: true, restoredLabel: parsed.label || id });
    } catch {
      res.status(500).json({ error: tSrv(lang, "রোলব্যাক ব্যর্থ।", "Snapshot rollback failed.") });
    }
  });

  app.delete("/api/superadmin/snapshots/:id", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: tSrv(lang, "অনুমতি নেই।", "Forbidden.") });
      return;
    }
    const id = String(req.params.id || "").trim();
    if (!/^[a-zA-Z0-9_-]{4,64}$/.test(id)) {
      res.status(400).json({ error: tSrv(lang, "সঠিক আইডি দিন।", "Invalid snapshot ID.") });
      return;
    }
    const filePath = path.resolve(SNAPSHOTS_DIR, `${id}.json`);
    if (!filePath.startsWith(SNAPSHOTS_DIR + path.sep) || !fs.existsSync(filePath)) {
      res.status(404).json({ error: tSrv(lang, "পাওয়া যায়নি।", "Not found.") });
      return;
    }
    try { fs.unlinkSync(filePath); } catch { /* ignore */ }
    res.json({ ok: true, snapshots: listSnapshotMeta() });
  });

  // 2B) Full Software Wipe -> Recycle Bin & Restore
  function listPlatformTrashMeta() {
    const items = Array.isArray(workspaceStore.platformTrash) ? workspaceStore.platformTrash : [];
    return items.map((it) => ({
      id: it.id,
      type: it.type,
      label: it.label,
      deletedAt: it.deletedAt,
      deletedBy: it.deletedBy,
      ts: it.ts,
      targetWorkspaceKey: it.targetWorkspaceKey || "",
      targetAccountId: it.targetAccountId || "",
      targetAgencyName: it.targetAgencyName || "",
      summary: it.summary,
    }));
  }

  app.get("/api/superadmin/platform-trash", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: tSrv(lang, "অনুমতি নেই।", "Forbidden.") });
      return;
    }
    res.json({ ok: true, items: listPlatformTrashMeta() });
  });

  app.post("/api/superadmin/platform-trash/wipe-all", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: tSrv(lang, "অনুমতি নেই।", "Forbidden.") });
      return;
    }
    const label = String(req.body?.label || "").trim().slice(0, 120) ||
      tSrv(lang, "ফুল সফটওয়্যার ডিলিট (রিসাইকেল বিনে সংরক্ষিত)", "Full Software Wipe (Saved in Recycle Bin)");
    const clientMasterSnapshot =
      req.body?.clientMasterSnapshot && typeof req.body.clientMasterSnapshot === "object"
        ? (req.body.clientMasterSnapshot as Record<string, unknown>)
        : null;

    let customersCount = 0;
    let worksCount = 0;
    Object.values(workspaceStore.workspaces || {}).forEach((wObj) => {
      if (wObj && typeof wObj === "object") {
        if (Array.isArray((wObj as Record<string, unknown>).customers)) {
          customersCount += ((wObj as Record<string, unknown>).customers as unknown[]).length;
        }
        if (Array.isArray((wObj as Record<string, unknown>).works)) {
          worksCount += ((wObj as Record<string, unknown>).works as unknown[]).length;
        }
      }
    });

    const deepClone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

    const trashItem: PlatformTrashItem = {
      id: `pt_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`,
      type: "full_software",
      label,
      deletedAt: fmtSrvTime(lang),
      deletedBy: claims.username || "admin",
      ts: Date.now(),
      summary: {
        accountsCount: workspaceStore.accounts.length,
        workspacesCount: Object.keys(workspaceStore.workspaces || {}).length,
        postsCount: communityStore.posts.length,
        customersCount,
        worksCount,
      },
      snapshot: {
        accounts: deepClone(workspaceStore.accounts || []),
        workspaces: deepClone(workspaceStore.workspaces || {}),
        superAdminMeta: deepClone(workspaceStore.superAdminMeta || {}),
        globalRules: deepClone(workspaceStore.globalRules || {}),
        subscriptionConfig: deepClone(workspaceStore.subscriptionConfig),
        subscriptionRequests: deepClone(workspaceStore.subscriptionRequests || []),
        coupons: deepClone(workspaceStore.coupons || []),
        saasReferrals: deepClone(workspaceStore.saasReferrals || []),
        announcements: deepClone(workspaceStore.announcements || []),
        webhookPayments: deepClone(workspaceStore.webhookPayments || []),
        webhookLogs: deepClone(workspaceStore.webhookLogs || []),
        nextUserId: Number(workspaceStore.nextUserId) || 2,
        community: deepClone(communityStore),
        clientMasterSnapshot: clientMasterSnapshot ? deepClone(clientMasterSnapshot) : null,
      },
    };

    if (!Array.isArray(workspaceStore.platformTrash)) workspaceStore.platformTrash = [];
    workspaceStore.platformTrash.unshift(trashItem);
    if (workspaceStore.platformTrash.length > 25) workspaceStore.platformTrash = workspaceStore.platformTrash.slice(0, 25);

    // Wipe live software data (keep Super Admin auth, profile, session, trusted IPs & platformTrash intact)
    workspaceStore.accounts = [];
    workspaceStore.workspaces = {};
    workspaceStore.superAdminMeta = {};
    workspaceStore.globalRules = { signupPolicy: "trial7", maintenanceMode: false };
    workspaceStore.subscriptionConfig = createDefaultSubscriptionConfig();
    workspaceStore.subscriptionRequests = [];
    workspaceStore.coupons = [];
    workspaceStore.saasReferrals = [];
    workspaceStore.announcements = [];
    workspaceStore.webhookPayments = [];
    workspaceStore.webhookLogs = [];
    workspaceStore.nextUserId = 2;

    const freshComm = createEmptyCommunity();
    communityStore.posts = freshComm.posts;
    communityStore.chat = freshComm.chat;
    communityStore.dms = freshComm.dms;
    communityStore.notifications = freshComm.notifications;
    communityStore.moderation = freshComm.moderation;

    persistWorkspaceStore();
    persistCommunityStore();
    broadcastCommunity();
    broadcastTeamEvent({ type: "platform_wiped_to_trash", by: claims.username, ts: Date.now() });

    res.json({ ok: true, trashId: trashItem.id, items: listPlatformTrashMeta() });
  });

  app.post("/api/superadmin/platform-trash/:id/restore", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: tSrv(lang, "অনুমতি নেই।", "Forbidden.") });
      return;
    }
    const id = String(req.params.id || "").trim();
    const list = Array.isArray(workspaceStore.platformTrash) ? workspaceStore.platformTrash : [];
    const idx = list.findIndex((x) => x.id === id);
    if (idx === -1) {
      res.status(404).json({ error: tSrv(lang, "রিসাইকেল বিনে এই ব্যাকআপটি পাওয়া যায়নি।", "Recycle bin item not found.") });
      return;
    }
    const item = list[idx];
    const snap = item.snapshot;
    if (!snap || typeof snap !== "object") {
      res.status(400).json({ error: tSrv(lang, "রিসাইকেল বিন ডেটা ক্ষতিগ্রস্ত।", "Corrupt recycle bin snapshot.") });
      return;
    }

    const deepClone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

    if (item.type === "single_agency") {
      const wKey = String(snap.singleWorkspaceKey || item.targetWorkspaceKey || "").trim();
      if (!wKey) {
        res.status(400).json({ error: tSrv(lang, "এজেন্সি কী পাওয়া যায়নি।", "Agency workspace key missing.") });
        return;
      }
      const nowEpoch = Date.now();
      const restoredRaw = snap.singleWorkspaceDb && typeof snap.singleWorkspaceDb === "object" ? deepClone(snap.singleWorkspaceDb) : {};
      workspaceStore.workspaces[wKey] = {
        ...restoredRaw,
        _resetEpoch: nowEpoch,
        _serverUpdatedAt: nowEpoch,
        _updatedBy: `agency_restore:${claims.username}`,
      };
      const br = snap.singleAccountBranding;
      if (br && typeof br === "object") {
        if (br.isMaster || wKey === "master") {
          workspaceStore.adminProfile = {
            ...workspaceStore.adminProfile,
            agencyName: String(br.agencyName || ""),
            agencyTagline: String(br.agencyTagline || ""),
            agencyLogoUrl: sanitizeProfileMediaUrl(br.agencyLogoUrl),
            agencyCoverUrl: sanitizeProfileMediaUrl(br.agencyCoverUrl),
          };
        } else if (br.accountId) {
          const ownerAcc = workspaceStore.accounts.find((a) => a.id === br.accountId);
          if (ownerAcc) {
            ownerAcc.agencyName = String(br.agencyName || "");
            ownerAcc.agencyTagline = String(br.agencyTagline || "");
            ownerAcc.agencyLogoUrl = sanitizeProfileMediaUrl(br.agencyLogoUrl);
            ownerAcc.agencyCoverUrl = sanitizeProfileMediaUrl(br.agencyCoverUrl);
            ownerAcc.updatedAt = nowEpoch;
          }
        }
      }
      workspaceStore.platformTrash = list.filter((x) => x.id !== id);
      persistWorkspaceStore();
      broadcastTeamEvent({
        type: "agency_restored_from_trash",
        workspaceKey: wKey,
        targetAccountId: item.targetAccountId || "",
        agencyName: item.targetAgencyName || "",
        resetEpoch: nowEpoch,
        by: claims.username,
        ts: nowEpoch,
      });
      res.json({
        ok: true,
        restoredType: "single_agency",
        workspaceKey: wKey,
        targetAccountId: item.targetAccountId || "",
        resetEpoch: nowEpoch,
        restoredLabel: item.label,
        restoredDb: workspaceStore.workspaces[wKey],
        items: listPlatformTrashMeta(),
      });
      return;
    }

    workspaceStore.accounts = Array.isArray(snap.accounts) ? deepClone(snap.accounts) : [];
    workspaceStore.workspaces = snap.workspaces && typeof snap.workspaces === "object" ? deepClone(snap.workspaces) : {};
    workspaceStore.superAdminMeta = snap.superAdminMeta && typeof snap.superAdminMeta === "object" ? deepClone(snap.superAdminMeta) : {};
    const prevAdminSecretOnRestore = String(workspaceStore.globalRules?.adminSecretPass || "").trim();
    workspaceStore.globalRules = snap.globalRules && typeof snap.globalRules === "object" ? stripSecretFieldsFromGlobalRules(deepClone(snap.globalRules)) : { signupPolicy: "trial7", maintenanceMode: false };
    if (prevAdminSecretOnRestore) workspaceStore.globalRules.adminSecretPass = prevAdminSecretOnRestore;
    workspaceStore.subscriptionConfig = normalizeSubscriptionConfig(snap.subscriptionConfig);
    workspaceStore.subscriptionRequests = Array.isArray(snap.subscriptionRequests) ? deepClone(snap.subscriptionRequests) : [];
    workspaceStore.coupons = Array.isArray(snap.coupons) ? deepClone(snap.coupons) : [];
    workspaceStore.saasReferrals = Array.isArray(snap.saasReferrals) ? deepClone(snap.saasReferrals) : [];
    workspaceStore.announcements = Array.isArray(snap.announcements) ? deepClone(snap.announcements) : [];
    workspaceStore.webhookPayments = Array.isArray(snap.webhookPayments) ? deepClone(snap.webhookPayments) : [];
    workspaceStore.webhookLogs = Array.isArray(snap.webhookLogs) ? deepClone(snap.webhookLogs) : [];
    workspaceStore.nextUserId = Number(snap.nextUserId) || 2;

    if (snap.community && typeof snap.community === "object") {
      const nc = normalizeCommunityStore(deepClone(snap.community));
      communityStore.posts = nc.posts;
      communityStore.chat = nc.chat;
      communityStore.dms = nc.dms;
      communityStore.notifications = nc.notifications;
      communityStore.moderation = nc.moderation;
    }

    workspaceStore.platformTrash = list.filter((x) => x.id !== id);
    persistWorkspaceStore();
    persistCommunityStore();
    broadcastCommunity();
    broadcastTeamEvent({ type: "platform_restored_from_trash", by: claims.username, ts: Date.now() });

    res.json({
      ok: true,
      restoredType: "full_software",
      restoredLabel: item.label,
      clientMasterSnapshot: snap.clientMasterSnapshot || null,
      items: listPlatformTrashMeta(),
    });
  });

  app.post("/api/superadmin/agency-reset", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: tSrv(lang, "অনুমতি নেই।", "Forbidden.") });
      return;
    }
    const targetId = String(req.body?.targetId || "").trim();
    const resetBranding = Boolean(req.body?.resetBranding);
    const customLabel = String(req.body?.label || "").trim().slice(0, 120);
    const clientFallbackDb =
      req.body?.clientFallbackDb && typeof req.body.clientFallbackDb === "object"
        ? (req.body.clientFallbackDb as Record<string, unknown>)
        : null;

    let isMaster = targetId === "master" || targetId === "legacy-super-admin";
    let rootId = "master";
    let ownerAcc: ServerAccount | undefined;

    if (!isMaster) {
      const found = workspaceStore.accounts.find((a) => a.id === targetId);
      if (!found) {
        res.status(404).json({ error: tSrv(lang, "এজেন্সি বা ইউজার পাওয়া যায়নি।", "Agency or user not found.") });
        return;
      }
      if (!found.ownerAccountId && (found.role === "staff" || found.role === "admin" || found.role === "super_admin")) {
        isMaster = true;
        rootId = "master";
      } else {
        rootId = found.ownerAccountId || found.id;
        ownerAcc = workspaceStore.accounts.find((a) => a.id === rootId) || found;
      }
    }

    const wKey = isMaster ? "master" : `acc_${rootId}`;
    const serverWs = workspaceStore.workspaces?.[wKey] as Record<string, unknown> | undefined;
    const rawSourceWs =
      serverWs && typeof serverWs === "object" && Object.keys(serverWs).length > 0
        ? serverWs
        : (clientFallbackDb || {});
    const deepClone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
    const snapWs = deepClone(rawSourceWs);
    const prevAg = (snapWs.agency && typeof snapWs.agency === "object") ? (snapWs.agency as Record<string, unknown>) : {};

    const brandingBefore = isMaster
      ? {
          isMaster: true,
          agencyName: String(workspaceStore.adminProfile?.agencyName || prevAg.name || ""),
          agencyTagline: String(workspaceStore.adminProfile?.agencyTagline || prevAg.tagline || ""),
          agencyLogoUrl: sanitizeProfileMediaUrl(workspaceStore.adminProfile?.agencyLogoUrl || prevAg.logoUrl || ""),
          agencyCoverUrl: sanitizeProfileMediaUrl(workspaceStore.adminProfile?.agencyCoverUrl || prevAg.coverUrl || ""),
        }
      : {
          accountId: ownerAcc!.id,
          isMaster: false,
          agencyName: String(ownerAcc!.agencyName || prevAg.name || ""),
          agencyTagline: String(ownerAcc!.agencyTagline || prevAg.tagline || ""),
          agencyLogoUrl: sanitizeProfileMediaUrl(ownerAcc!.agencyLogoUrl || prevAg.logoUrl || ""),
          agencyCoverUrl: sanitizeProfileMediaUrl(ownerAcc!.agencyCoverUrl || prevAg.coverUrl || ""),
        };

    const displayAgencyName =
      brandingBefore.agencyName ||
      (isMaster ? "Master Agency" : `${ownerAcc?.name || ownerAcc?.username || "Agency"}`) ||
      wKey;

    const customersCount = Array.isArray(snapWs.customers) ? snapWs.customers.length : 0;
    const worksCount = Array.isArray(snapWs.works) ? snapWs.works.length : 0;
    const teamAccountsCount = isMaster
      ? 1 + workspaceStore.accounts.filter((a) => !a.ownerAccountId && (a.role === "admin" || a.role === "staff")).length
      : 1 + workspaceStore.accounts.filter((a) => a.ownerAccountId === rootId).length;

    const nowEpoch = Date.now();
    const trashItem: PlatformTrashItem = {
      id: `pt_${nowEpoch.toString(36)}_${crypto.randomBytes(3).toString("hex")}`,
      type: "single_agency",
      label: customLabel || tSrv(lang, `${displayAgencyName} — একক এজেন্সি রিসেট`, `${displayAgencyName} — Single Agency Reset`),
      deletedAt: fmtSrvTime(lang),
      deletedBy: claims.username || "admin",
      ts: nowEpoch,
      targetWorkspaceKey: wKey,
      targetAccountId: isMaster ? "master" : rootId,
      targetAgencyName: displayAgencyName,
      summary: {
        accountsCount: teamAccountsCount,
        workspacesCount: 1,
        postsCount: 0,
        customersCount,
        worksCount,
      },
      snapshot: {
        singleWorkspaceKey: wKey,
        singleWorkspaceDb: snapWs,
        singleAccountBranding: brandingBefore,
      },
    };

    if (!Array.isArray(workspaceStore.platformTrash)) workspaceStore.platformTrash = [];
    workspaceStore.platformTrash.unshift(trashItem);
    if (workspaceStore.platformTrash.length > 25) workspaceStore.platformTrash = workspaceStore.platformTrash.slice(0, 25);

    workspaceStore.workspaces[wKey] = {
      updatedAt: nowEpoch,
      _resetEpoch: nowEpoch,
      _serverUpdatedAt: nowEpoch,
      _updatedBy: `agency_reset:${claims.username}`,
      agency: resetBranding ? {} : deepClone(prevAg),
    };

    if (resetBranding) {
      if (isMaster) {
        workspaceStore.adminProfile = {
          ...workspaceStore.adminProfile,
          agencyName: "",
          agencyTagline: "",
          agencyLogoUrl: "",
          agencyCoverUrl: "",
        };
      } else if (ownerAcc) {
        ownerAcc.agencyName = "";
        ownerAcc.agencyTagline = "";
        ownerAcc.agencyLogoUrl = "";
        ownerAcc.agencyCoverUrl = "";
        ownerAcc.updatedAt = nowEpoch;
      }
    }

    persistWorkspaceStore();
    broadcastTeamEvent({
      type: "agency_reset_to_trash",
      workspaceKey: wKey,
      targetAccountId: isMaster ? "master" : rootId,
      agencyName: displayAgencyName,
      resetBranding,
      resetEpoch: nowEpoch,
      by: claims.username,
      ts: nowEpoch,
    });

    res.json({
      ok: true,
      trashId: trashItem.id,
      workspaceKey: wKey,
      targetAccountId: isMaster ? "master" : rootId,
      targetAgencyName: displayAgencyName,
      resetBranding,
      resetEpoch: nowEpoch,
      items: listPlatformTrashMeta(),
    });
  });

  app.delete("/api/superadmin/platform-trash/:id", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: tSrv(lang, "অনুমতি নেই।", "Forbidden.") });
      return;
    }
    const id = String(req.params.id || "").trim();
    workspaceStore.platformTrash = (workspaceStore.platformTrash || []).filter((x) => x.id !== id);
    persistWorkspaceStore();
    res.json({ ok: true, items: listPlatformTrashMeta() });
  });

  // 3) Targeted Popup Announcements & Read-Receipts
  function sanitizeAnnouncementUrl(raw: unknown): string {
    const s = String(raw || "").trim().slice(0, 300);
    if (!s) return "";
    if (/^https?:\/\//i.test(s)) return s;
    return "";
  }
  function announcementMatchesAccount(ann: TargetedAnnouncement, claims: AuthSessionClaims): boolean {
    if (!ann.active) return false;
    if (ann.target === "all") return true;
    if (claims.role === "super_admin") return true;
    const acc = workspaceStore.accounts.find((a) => a.id === claims.id);
    if (ann.target === "staff") return claims.role === "staff";
    if (ann.target === "user") return claims.role === "user";
    if (!acc) return false;
    const planLower = String(acc.plan || "Trial").toLowerCase();
    if (ann.target === "trial") return planLower === "trial" && !acc.subscriptionBypass;
    if (ann.target === "paid") return planLower !== "trial" && !acc.subscriptionBypass;
    if (ann.target === "expiring") {
      if (acc.subscriptionBypass || !acc.expiryDate) return false;
      const dLeft = Math.ceil((new Date(`${acc.expiryDate}T00:00:00Z`).getTime() - new Date(`${todayUtcStr()}T00:00:00Z`).getTime()) / 86400000);
      return dLeft <= 7;
    }
    return false;
  }

  app.get("/api/announcements", (req, res) => {
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const list = workspaceStore.announcements || [];
    if (claims.role === "super_admin") {
      res.json({ ok: true, announcements: list });
      return;
    }
    const uname = claims.username.toLowerCase();
    const visible = list
      .filter((a) => announcementMatchesAccount(a, claims))
      .map((a) => ({
        id: a.id,
        title: a.title,
        message: a.message,
        target: a.target,
        level: a.level,
        ctaLabel: a.ctaLabel || "",
        ctaUrl: a.ctaUrl || "",
        createdBy: a.createdBy,
        createdAt: a.createdAt,
        time: a.time,
        readByMe: (a.readBy || []).includes(uname),
      }));
    res.json({ ok: true, announcements: visible });
  });

  app.post("/api/announcements", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: tSrv(lang, "শুধু সুপার অ্যাডমিন অ্যানাউন্সমেন্ট তৈরি করতে পারবেন।", "Only Super Admin can create announcements.") });
      return;
    }
    const title = String(req.body?.title || "").trim().slice(0, 120);
    const message = String(req.body?.message || "").trim().slice(0, 800);
    if (!title || !message) {
      res.status(400).json({ error: tSrv(lang, "শিরোনাম ও বার্তা লিখুন।", "Title and message are required.") });
      return;
    }
    const targetRaw = String(req.body?.target || "all");
    const target = (["all", "trial", "expiring", "paid", "staff", "user"].includes(targetRaw) ? targetRaw : "all") as TargetedAnnouncement["target"];
    const levelRaw = String(req.body?.level || "info");
    const level = (["info", "warn", "urgent"].includes(levelRaw) ? levelRaw : "info") as TargetedAnnouncement["level"];
    const item: TargetedAnnouncement = {
      id: `ann_${Date.now().toString(36)}_${crypto.randomBytes(2).toString("hex")}`,
      title,
      message,
      target,
      level,
      ctaLabel: String(req.body?.ctaLabel || "").trim().slice(0, 50),
      ctaUrl: sanitizeAnnouncementUrl(req.body?.ctaUrl),
      active: true,
      createdBy: claims.name || claims.username,
      createdAt: Date.now(),
      time: fmtSrvTime("en"),
      readBy: [],
    };
    workspaceStore.announcements = [item, ...(workspaceStore.announcements || [])].slice(0, 40);
    persistWorkspaceStore();
    broadcastTeamEvent({ type: "targeted_announcement", announcement: item });
    res.json({ ok: true, announcement: item, announcements: workspaceStore.announcements });
  });

  app.post("/api/announcements/:id/read", (req, res) => {
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const id = String(req.params.id || "").trim();
    const item = (workspaceStore.announcements || []).find((a) => a.id === id);
    if (!item) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    const uname = claims.username.toLowerCase();
    if (!item.readBy.includes(uname)) {
      item.readBy.push(uname);
      persistWorkspaceStore();
    }
    res.json({ ok: true });
  });

  app.post("/api/announcements/:id/toggle", (req, res) => {
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    const item = (workspaceStore.announcements || []).find((a) => a.id === req.params.id);
    if (!item) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    item.active = !item.active;
    persistWorkspaceStore();
    res.json({ ok: true, announcement: item, announcements: workspaceStore.announcements });
  });

  app.delete("/api/announcements/:id", (req, res) => {
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    workspaceStore.announcements = (workspaceStore.announcements || []).filter((a) => a.id !== req.params.id);
    persistWorkspaceStore();
    res.json({ ok: true, announcements: workspaceStore.announcements });
  });

  // 4) Subscription Request Invoice Data
  app.get("/api/subscription/requests/:id/invoice", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const item = workspaceStore.subscriptionRequests.find((r) => r.id === req.params.id);
    if (!item) {
      res.status(404).json({ error: tSrv(lang, "ইনভয়েস পাওয়া যায়নি।", "Invoice not found.") });
      return;
    }
    if (claims.role !== "super_admin" && item.userId !== claims.id) {
      res.status(403).json({ error: tSrv(lang, "অনুমতি নেই।", "Forbidden.") });
      return;
    }
    const acc = workspaceStore.accounts.find((a) => a.id === item.userId);
    res.json({
      ok: true,
      invoice: {
        invoiceNo: `INV-SUB-${item.id.slice(-6).toUpperCase()}`,
        request: item,
        issuerName: getPlatformIssuerName(lang),
        issuerPhone: String(workspaceStore.adminProfile?.phone || ""),
        issuerEmail: String(workspaceStore.adminProfile?.email || ""),
        validUntil: acc?.expiryDate || (item.planKey === "lifetime" ? "Lifetime" : ""),
      },
    });
  });

  // 5) Webhook Event Logs & Super Admin Trusted IP Allowlist
  app.get("/api/superadmin/webhook-logs", (req, res) => {
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    res.json({ ok: true, logs: (workspaceStore.webhookLogs || []).slice(0, 100) });
  });

  app.post("/api/superadmin/webhook-logs/clear", (req, res) => {
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    workspaceStore.webhookLogs = [];
    persistWorkspaceStore();
    res.json({ ok: true });
  });

  app.get("/api/superadmin/trusted-ips", (req, res) => {
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    res.json({
      ok: true,
      currentIp: extractClientIp(req),
      trustedAdminIps: workspaceStore.trustedAdminIps || [],
      envBypass: process.env.ADMIN_BYPASS_IP_GUARD === "true",
    });
  });

  app.post("/api/superadmin/trusted-ips", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    const rawList = Array.isArray(req.body?.trustedAdminIps) ? req.body.trustedAdminIps : [];
    const cleaned = Array.from(new Set(
      rawList
        .map((x: unknown) => String(x || "").trim().slice(0, 64))
        .filter((ip: string) => Boolean(ip) && /^[a-zA-Z0-9.:_-]+$/.test(ip))
    )).slice(0, 30) as string[];
    const callerIp = extractClientIp(req);
    if (cleaned.length > 0 && !cleaned.includes(callerIp) && !req.body?.allowWithoutCurrentIp) {
      res.status(400).json({
        error: tSrv(lang, `নিজের বর্তমান IP (${callerIp}) তালিকায় না রাখলে আপনি নিজেই লক হয়ে যাবেন — আগে বর্তমান IP যোগ করুন।`, `Include your current IP (${callerIp}) so you don't lock yourself out.`),
      });
      return;
    }
    workspaceStore.trustedAdminIps = cleaned;
    persistWorkspaceStore();
    res.json({ ok: true, currentIp: callerIp, trustedAdminIps: workspaceStore.trustedAdminIps });
  });

  function verifyCallerPasswordForAuthAction(claims: AuthSessionClaims, rawPass: string): { ok: boolean; isAdmin: boolean; acc?: ServerAccount } {
    if (claims.id === "legacy-super-admin") {
      return { ok: verifySuperAdminPassword(rawPass).valid, isAdmin: true };
    }
    const acc = workspaceStore.accounts.find((a) => a.id === claims.id);
    if (!acc) return { ok: false, isAdmin: false };
    return { ok: verifyServerPass(rawPass, acc.passwordHash), isAdmin: false, acc };
  }

  app.post("/api/auth/2fa/setup", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "অনুমতি নেই।", "Unauthorized.") });
      return;
    }
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (!password) {
      res.status(400).json({ error: tSrv(lang, "বর্তমান পাসওয়ার্ড দিন।", "Enter current password.") });
      return;
    }
    const authChk = verifyCallerPasswordForAuthAction(claims, password);
    if (!authChk.ok) {
      res.status(401).json({ error: tSrv(lang, "বর্তমান পাসওয়ার্ড সঠিক নয়।", "Current password is incorrect.") });
      return;
    }
    const secretBase32 = base32Encode(crypto.randomBytes(20));
    const pendingSecretEnc = encrypt2faSecret(secretBase32);
    if (authChk.isAdmin) {
      workspaceStore.adminTwoFactor = {
        enabled: Boolean(workspaceStore.adminTwoFactor?.enabled),
        secretEnc: workspaceStore.adminTwoFactor?.secretEnc || "",
        pendingSecretEnc,
        recoveryHashes: workspaceStore.adminTwoFactor?.recoveryHashes || [],
        enabledAt: workspaceStore.adminTwoFactor?.enabledAt,
      };
    } else if (authChk.acc) {
      authChk.acc.twoFactor = {
        enabled: Boolean(authChk.acc.twoFactor?.enabled),
        secretEnc: authChk.acc.twoFactor?.secretEnc || "",
        pendingSecretEnc,
        recoveryHashes: authChk.acc.twoFactor?.recoveryHashes || [],
        enabledAt: authChk.acc.twoFactor?.enabledAt,
      };
    }
    persistWorkspaceStore();
    const labelUser = encodeURIComponent(`AdsHisab:${claims.username}`);
    const issuer = encodeURIComponent("Ads Hisab Pro");
    const otpauthUrl = `otpauth://totp/${labelUser}?secret=${secretBase32}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`;
    res.json({ ok: true, otpauthUrl, manualSecret: secretBase32 });
  });

  app.post("/api/auth/2fa/confirm", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "অনুমতি নেই।", "Unauthorized.") });
      return;
    }
    const code = typeof req.body?.code === "string" ? req.body.code.trim() : "";
    const acc = claims.id === "legacy-super-admin" ? null : workspaceStore.accounts.find((a) => a.id === claims.id);
    const cfg = claims.id === "legacy-super-admin" ? workspaceStore.adminTwoFactor : acc?.twoFactor;
    if (!cfg?.pendingSecretEnc) {
      res.status(400).json({ error: tSrv(lang, "আগে 2FA সেটআপ শুরু করুন।", "Start 2FA setup first.") });
      return;
    }
    const pendingSecret = decrypt2faSecret(cfg.pendingSecretEnc);
    if (!pendingSecret || !verifyTotpCode(pendingSecret, code, 2)) {
      res.status(400).json({ error: tSrv(lang, "৬ সংখ্যার কোডটি সঠিক নয় — অ্যাপের সময় ও কোড যাচাই করুন।", "Invalid 6-digit code — verify Authenticator time and try again.") });
      return;
    }
    const recoveryCodes = generateRecoveryCodes(6);
    const nextCfg: TwoFactorConfig = {
      enabled: true,
      secretEnc: cfg.pendingSecretEnc,
      recoveryHashes: recoveryCodes.map(hashRecoveryCode),
      enabledAt: Date.now(),
    };
    if (claims.id === "legacy-super-admin") {
      workspaceStore.adminTwoFactor = nextCfg;
    } else if (acc) {
      acc.twoFactor = nextCfg;
      acc.updatedAt = Date.now();
    }
    persistWorkspaceStore();
    res.json({
      ok: true,
      twoFactorEnabled: true,
      recoveryCodes,
      account: acc ? sanitizeAccountForClient(acc) : buildSuperAdminAccountPayload(),
    });
  });

  app.post("/api/auth/2fa/cancel", (req, res) => {
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    if (claims.id === "legacy-super-admin") {
      if (workspaceStore.adminTwoFactor && !workspaceStore.adminTwoFactor.enabled) {
        workspaceStore.adminTwoFactor = undefined;
      } else if (workspaceStore.adminTwoFactor) {
        delete workspaceStore.adminTwoFactor.pendingSecretEnc;
      }
      persistWorkspaceStore();
      res.json({ ok: true });
      return;
    }
    const acc = workspaceStore.accounts.find((a) => a.id === claims.id);
    if (acc?.twoFactor) {
      if (!acc.twoFactor.enabled) acc.twoFactor = undefined;
      else delete acc.twoFactor.pendingSecretEnc;
      persistWorkspaceStore();
    }
    res.json({ ok: true });
  });

  app.post("/api/auth/2fa/disable", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "অনুমতি নেই।", "Unauthorized.") });
      return;
    }
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    const code = typeof req.body?.code === "string" ? req.body.code.trim() : "";
    const authChk = verifyCallerPasswordForAuthAction(claims, password);
    if (!authChk.ok) {
      res.status(401).json({ error: tSrv(lang, "বর্তমান পাসওয়ার্ড সঠিক নয়।", "Current password is incorrect.") });
      return;
    }
    const cfg = authChk.isAdmin ? workspaceStore.adminTwoFactor : authChk.acc?.twoFactor;
    if (cfg?.enabled) {
      const check2fa = verifyTwoFactorForConfig(cfg, code);
      if (!check2fa.valid) {
        res.status(400).json({ error: tSrv(lang, "সঠিক 2FA বা রিকভারি কোড দিন।", "Enter a valid 2FA or recovery code.") });
        return;
      }
    }
    if (authChk.isAdmin) {
      workspaceStore.adminTwoFactor = undefined;
    } else if (authChk.acc) {
      authChk.acc.twoFactor = undefined;
      authChk.acc.updatedAt = Date.now();
    }
    persistWorkspaceStore();
    res.json({
      ok: true,
      twoFactorEnabled: false,
      account: authChk.acc ? sanitizeAccountForClient(authChk.acc) : buildSuperAdminAccountPayload(),
    });
  });

  app.post("/api/auth/update-profile", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "অনুমতি নেই।", "Unauthorized.") });
      return;
    }
    const activeCheck = verifyActiveServerAccount(claims, lang);
    if (!activeCheck.ok) {
      res.status(activeCheck.status).json(activeCheck);
      return;
    }
    const name = typeof req.body?.name === "string" ? req.body.name.trim().slice(0, 80) : "";
    const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase().slice(0, 100) : "";
    const phone = typeof req.body?.phone === "string" ? req.body.phone.trim().slice(0, 30) : "";
    const hasPic = typeof req.body?.pic === "string";
    const hasCoverPic = typeof req.body?.coverPic === "string";
    const hasBio = typeof req.body?.bio === "string";
    const hasWebsite = typeof req.body?.website === "string";
    const hasAgencyName = typeof req.body?.agencyName === "string";
    const hasAgencyTagline = typeof req.body?.agencyTagline === "string";
    const hasAgencyWebsite = typeof req.body?.agencyWebsite === "string";
    const hasAgencyLogo = typeof req.body?.agencyLogoUrl === "string";
    const hasAgencyCover = typeof req.body?.agencyCoverUrl === "string";
    const nextPic = hasPic ? sanitizeProfileMediaUrl(req.body.pic) : undefined;
    const nextCoverPic = hasCoverPic ? sanitizeProfileMediaUrl(req.body.coverPic) : undefined;
    const nextBio = hasBio ? String(req.body.bio).trim().slice(0, 240) : undefined;
    const nextWebsite = hasWebsite ? sanitizeWebsiteUrl(req.body.website) : undefined;
    const nextAgencyName = hasAgencyName ? String(req.body.agencyName).trim().slice(0, 90) : undefined;
    const nextAgencyTagline = hasAgencyTagline ? String(req.body.agencyTagline).trim().slice(0, 140) : undefined;
    const nextAgencyWebsite = hasAgencyWebsite ? sanitizeWebsiteUrl(req.body.agencyWebsite) : undefined;
    const nextAgencyLogo = hasAgencyLogo ? sanitizeProfileMediaUrl(req.body.agencyLogoUrl) : undefined;
    const nextAgencyCover = hasAgencyCover ? sanitizeProfileMediaUrl(req.body.agencyCoverUrl) : undefined;
    if (!name) {
      res.status(400).json({ error: tSrv(lang, "নাম লিখুন।", "Name is required.") });
      return;
    }
    if (claims.id === "legacy-super-admin") {
      const prevEmail = String(workspaceStore.adminProfile?.email || "").trim().toLowerCase();
      const prevPhone = String(workspaceStore.adminProfile?.phone || "").trim();
      workspaceStore.adminProfile = {
        ...workspaceStore.adminProfile,
        name,
        email: email || prevEmail,
        phone: phone || prevPhone,
        ...(hasPic ? { pic: nextPic } : {}),
        ...(hasCoverPic ? { coverPic: nextCoverPic } : {}),
        ...(hasBio ? { bio: nextBio } : {}),
        ...(hasWebsite ? { website: nextWebsite } : {}),
        ...(hasAgencyName ? { agencyName: nextAgencyName } : {}),
        ...(hasAgencyTagline ? { agencyTagline: nextAgencyTagline } : {}),
        ...(hasAgencyWebsite ? { agencyWebsite: nextAgencyWebsite } : {}),
        ...(hasAgencyLogo ? { agencyLogoUrl: nextAgencyLogo } : {}),
        ...(hasAgencyCover ? { agencyCoverUrl: nextAgencyCover } : {}),
      };
      if (email && email !== prevEmail) {
        workspaceStore.adminEmailVerified = false;
        workspaceStore.adminEmailVerifiedAt = 0;
      }
      if (phone && phone !== prevPhone) {
        workspaceStore.adminPhoneVerified = false;
        workspaceStore.adminPhoneVerifiedAt = 0;
      }
      persistWorkspaceStore();
      res.json({ ok: true, account: buildSuperAdminAccountPayload() });
      return;
    }
    const acc = activeCheck.acc!;
    const prevEmail = String(acc.email || "").trim().toLowerCase();
    const prevPhone = String(acc.phone || "").trim();
    if (email && email !== prevEmail && workspaceStore.accounts.some((a) => a.id !== acc.id && a.email === email)) {
      res.status(409).json({ error: tSrv(lang, "এই ইমেইলটি অন্য অ্যাকাউন্টে ব্যবহৃত হচ্ছে।", "Email already in use by another account.") });
      return;
    }
    acc.name = name;
    if (email) {
      acc.email = email;
      if (email !== prevEmail) {
        acc.emailVerified = false;
        acc.emailVerifiedAt = 0;
      }
    }
    if (phone) {
      acc.phone = phone;
      if (phone !== prevPhone) {
        acc.phoneVerified = false;
        acc.phoneVerifiedAt = 0;
      }
    }
    if (hasPic) acc.pic = nextPic;
    if (hasCoverPic) acc.coverPic = nextCoverPic;
    if (hasBio) acc.bio = nextBio;
    if (hasWebsite) acc.website = nextWebsite;
    if (hasAgencyName) acc.agencyName = nextAgencyName;
    if (hasAgencyTagline) acc.agencyTagline = nextAgencyTagline;
    if (hasAgencyWebsite) acc.agencyWebsite = nextAgencyWebsite;
    if (hasAgencyLogo) acc.agencyLogoUrl = nextAgencyLogo;
    if (hasAgencyCover) acc.agencyCoverUrl = nextAgencyCover;
    acc.updatedAt = Date.now();
    persistWorkspaceStore();
    res.json({ ok: true, account: sanitizeAccountForClient(acc) });
  });

  app.post("/api/auth/verify-email/send", async (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "অনুমতি নেই।", "Unauthorized.") });
      return;
    }
    const activeCheck = verifyActiveServerAccount(claims, lang);
    if (!activeCheck.ok) {
      res.status(activeCheck.status).json(activeCheck);
      return;
    }
    const rawEmail = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const currentEmail = claims.id === "legacy-super-admin"
      ? String(workspaceStore.adminProfile?.email || "").trim().toLowerCase()
      : String(activeCheck.acc?.email || "").trim().toLowerCase();
    const isAlreadyEmailVerified = claims.id === "legacy-super-admin"
      ? Boolean(workspaceStore.adminEmailVerified)
      : Boolean(activeCheck.acc?.emailVerified);
    const targetEmail = (rawEmail || currentEmail).slice(0, 100);
    const emailCheck = validateSignupEmailFormat(targetEmail, lang);
    if (!emailCheck.ok) {
      res.status(400).json({ error: emailCheck.error });
      return;
    }
    if (!(await hasRealMailServerMx(emailCheck.domain))) {
      res.status(400).json({ error: tSrv(lang, "এই ইমেইল ডোমেইনের কোনো আসল মেইল সার্ভার নেই — আসল Gmail দিন।", "No real mail server found for this email domain — enter a real Gmail.") });
      return;
    }
    if (isAlreadyEmailVerified && currentEmail && targetEmail === currentEmail) {
      res.status(400).json({
        alreadyVerified: true,
        error: tSrv(lang, "✅ আপনার এই Gmail আগেই ভেরিফাইড করা আছে — পুনরায় ভেরিফাই করার প্রয়োজন নেই।", "✅ This Gmail address is already verified."),
      });
      return;
    }
    if (claims.id !== "legacy-super-admin" && targetEmail !== currentEmail && workspaceStore.accounts.some((a) => a.id !== claims.id && (a.email === targetEmail || canonicalEmailKey(a.email) === emailCheck.canonical))) {
      res.status(409).json({ error: tSrv(lang, "এই ইমেইলটি অন্য অ্যাকাউন্টে ব্যবহৃত হচ্ছে।", "Email already in use by another account.") });
      return;
    }
    if (!isEmailVerificationConfigured()) {
      res.status(400).json({
        emailNotConfigured: true,
        error: tSrv(
          lang,
          "Gmail ইমেইল ভেরিফিকেশন চালু করতে সার্ভারের Environment-এ GMAIL_USER ও GMAIL_APP_PASSWORD সেট করুন।",
          "Set GMAIL_USER and GMAIL_APP_PASSWORD in server Environment to enable Gmail OTP verification."
        ),
      });
      return;
    }
    workspaceStore.verificationChallenges = workspaceStore.verificationChallenges || {};
    const cKey = `${claims.id}:email`;
    const prev = workspaceStore.verificationChallenges[cKey];
    const now = Date.now();
    if (prev && now - prev.lastSentAt < 45000) {
      const waitSec = Math.ceil((45000 - (now - prev.lastSentAt)) / 1000);
      res.status(429).json({ error: tSrv(lang, `পুনরায় কোড পাঠাতে ${waitSec} সেকেন্ড অপেক্ষা করুন।`, `Please wait ${waitSec}s before requesting another code.`) });
      return;
    }
    const code = String(crypto.randomInt(100000, 1000000));
    workspaceStore.verificationChallenges[cKey] = {
      userId: claims.id,
      channel: "email",
      target: targetEmail,
      codeHash: hashVerificationOtp(claims.id, "email", targetEmail, code),
      exp: now + 10 * 60 * 1000,
      attempts: 0,
      lastSentAt: now,
    };
    persistWorkspaceStore();
    const recipientName = claims.id === "legacy-super-admin"
      ? String(workspaceStore.adminProfile?.name || "").trim()
      : String(activeCheck.acc?.name || "").trim();
    const sent = await dispatchEmailVerificationOtp(targetEmail, code, lang, recipientName);
    if (!sent.ok) {
      delete workspaceStore.verificationChallenges[cKey];
      persistWorkspaceStore();
      res.status(502).json({ error: sent.error || tSrv(lang, "ইমেইল পাঠানো যায়নি।", "Failed to send email.") });
      return;
    }
    res.json({ ok: true, maskedTarget: maskEmailAddress(targetEmail) });
  });

  app.post("/api/auth/verify-email/confirm", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "অনুমতি নেই।", "Unauthorized.") });
      return;
    }
    const activeCheck = verifyActiveServerAccount(claims, lang);
    if (!activeCheck.ok) {
      res.status(activeCheck.status).json(activeCheck);
      return;
    }
    const code = String(req.body?.code || "").replace(/\s+/g, "");
    const cKey = `${claims.id}:email`;
    const chal = workspaceStore.verificationChallenges?.[cKey];
    if (!chal || Date.now() > chal.exp) {
      if (workspaceStore.verificationChallenges && chal) {
        delete workspaceStore.verificationChallenges[cKey];
        persistWorkspaceStore();
      }
      res.status(400).json({ error: tSrv(lang, "কোডটির মেয়াদ শেষ বা পাঠানো হয়নি — আবার কোড পাঠান।", "Verification code expired or missing — request a new code.") });
      return;
    }
    if (chal.attempts >= 5) {
      delete workspaceStore.verificationChallenges![cKey];
      persistWorkspaceStore();
      res.status(429).json({ error: tSrv(lang, "অনেকবার ভুল কোড দিয়েছেন — নতুন কোড পাঠান।", "Too many wrong attempts — request a new code.") });
      return;
    }
    const expectedHash = hashVerificationOtp(claims.id, "email", chal.target, code);
    if (!/^\d{6}$/.test(code) || !timingSafeStrEqual(expectedHash, chal.codeHash)) {
      chal.attempts += 1;
      persistWorkspaceStore();
      res.status(400).json({ error: tSrv(lang, "৬ সংখ্যার ইমেইল কোডটি সঠিক নয়।", "Invalid 6-digit email verification code.") });
      return;
    }
    delete workspaceStore.verificationChallenges![cKey];
    const now = Date.now();
    if (claims.id === "legacy-super-admin") {
      workspaceStore.adminProfile = { ...workspaceStore.adminProfile, email: chal.target };
      workspaceStore.adminEmailVerified = true;
      workspaceStore.adminEmailVerifiedAt = now;
      persistWorkspaceStore();
      res.json({ ok: true, account: buildSuperAdminAccountPayload() });
      return;
    }
    const acc = activeCheck.acc!;
    acc.email = chal.target;
    acc.emailVerified = true;
    acc.emailVerifiedAt = now;
    acc.updatedAt = now;
    persistWorkspaceStore();
    res.json({ ok: true, account: sanitizeAccountForClient(acc) });
  });

  app.post("/api/auth/verify-email/google", async (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "অনুমতি নেই।", "Unauthorized.") });
      return;
    }
    const activeCheck = verifyActiveServerAccount(claims, lang);
    if (!activeCheck.ok) {
      res.status(activeCheck.status).json(activeCheck);
      return;
    }
    const googleIdToken = typeof req.body?.googleIdToken === "string" ? req.body.googleIdToken.trim() : "";
    const gRes = await verifyFirebaseGoogleIdToken(googleIdToken, lang);
    if (!gRes.ok) {
      res.status(400).json({ error: gRes.error || tSrv(lang, "Google Gmail যাচাই ব্যর্থ হয়েছে।", "Google email verification failed.") });
      return;
    }
    if (claims.id !== "legacy-super-admin" && workspaceStore.accounts.some((a) => a.id !== claims.id && (a.email === gRes.email || canonicalEmailKey(a.email) === gRes.canonical))) {
      res.status(409).json({ error: tSrv(lang, "এই Gmail অন্য একটি অ্যাকাউন্টে আগেই ভেরিফাইড/ব্যবহৃত আছে।", "This Gmail is already used by another account.") });
      return;
    }
    const now = Date.now();
    if (claims.id === "legacy-super-admin") {
      workspaceStore.adminProfile = { ...workspaceStore.adminProfile, email: gRes.email };
      workspaceStore.adminEmailVerified = true;
      workspaceStore.adminEmailVerifiedAt = now;
      persistWorkspaceStore();
      res.json({ ok: true, account: buildSuperAdminAccountPayload() });
      return;
    }
    const acc = activeCheck.acc!;
    acc.email = gRes.email;
    acc.emailVerified = true;
    acc.emailVerifiedAt = now;
    acc.updatedAt = now;
    persistWorkspaceStore();
    res.json({ ok: true, account: sanitizeAccountForClient(acc) });
  });

  app.post("/api/auth/verify-phone/send", async (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "অনুমতি নেই।", "Unauthorized.") });
      return;
    }
    const activeCheck = verifyActiveServerAccount(claims, lang);
    if (!activeCheck.ok) {
      res.status(activeCheck.status).json(activeCheck);
      return;
    }
    const rawPhone = typeof req.body?.phone === "string" ? req.body.phone.trim() : "";
    const curPhone = claims.id === "legacy-super-admin"
      ? String(workspaceStore.adminProfile?.phone || "").trim()
      : String(activeCheck.acc?.phone || "").trim();
    const isAlreadyPhoneVerified = claims.id === "legacy-super-admin"
      ? Boolean(workspaceStore.adminPhoneVerified)
      : Boolean(activeCheck.acc?.phoneVerified);
    const targetPhone = (rawPhone || curPhone).replace(/[^\d+]/g, "").slice(0, 20);
    const digits = targetPhone.replace(/\D/g, "");
    const curDigits = curPhone.replace(/\D/g, "");
    if (digits.length < 10 || digits.length > 15) {
      res.status(400).json({ error: tSrv(lang, "সঠিক মোবাইল নম্বর দিন (যেমন: 017XXXXXXXX)।", "Enter a valid mobile number (e.g. 017XXXXXXXX).") });
      return;
    }
    if (isAlreadyPhoneVerified && curDigits && digits === curDigits) {
      res.status(400).json({
        alreadyVerified: true,
        error: tSrv(lang, "✅ আপনার এই মোবাইল নম্বর আগেই ভেরিফাইড করা আছে — পুনরায় ভেরিফাই করার প্রয়োজন নেই।", "✅ This mobile number is already verified."),
      });
      return;
    }
    if (!isSmsVerificationConfigured()) {
      const adminWhatsapp = getAdminWhatsappNumber();
      res.status(400).json({
        smsNotConfigured: true,
        adminWhatsapp,
        error: tSrv(
          lang,
          "সার্ভারে অটো SMS/WhatsApp API সেটআপ নেই — নিচের '💬 WhatsApp-এ ভেরিফাই করুন' বাটনে চাপ দিয়ে ফ্রি পদ্ধতিতে ভেরিফাই করুন।",
          "No automated SMS/WhatsApp API is configured — use the free '💬 Verify via WhatsApp' button instead."
        ),
      });
      return;
    }
    workspaceStore.verificationChallenges = workspaceStore.verificationChallenges || {};
    const cKey = `${claims.id}:phone`;
    const prev = workspaceStore.verificationChallenges[cKey];
    const now = Date.now();
    if (prev && now - prev.lastSentAt < 45000) {
      const waitSec = Math.ceil((45000 - (now - prev.lastSentAt)) / 1000);
      res.status(429).json({ error: tSrv(lang, `পুনরায় কোড পাঠাতে ${waitSec} সেকেন্ড অপেক্ষা করুন।`, `Please wait ${waitSec}s before requesting another code.`) });
      return;
    }
    const code = String(crypto.randomInt(100000, 1000000));
    workspaceStore.verificationChallenges[cKey] = {
      userId: claims.id,
      channel: "phone",
      target: targetPhone,
      codeHash: hashVerificationOtp(claims.id, "phone", targetPhone, code),
      exp: now + 10 * 60 * 1000,
      attempts: 0,
      lastSentAt: now,
    };
    persistWorkspaceStore();
    const sent = await dispatchSmsVerificationOtp(targetPhone, code, lang);
    if (!sent.ok) {
      delete workspaceStore.verificationChallenges[cKey];
      persistWorkspaceStore();
      res.status(502).json({ error: sent.error || tSrv(lang, "কোড পাঠানো যায়নি।", "Failed to send verification code.") });
      return;
    }
    res.json({ ok: true, channel: sent.channel || "sms", maskedTarget: maskPhoneNumber(targetPhone) });
  });

  app.post("/api/auth/verify-phone/request-whatsapp", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "অনুমতি নেই।", "Unauthorized.") });
      return;
    }
    const activeCheck = verifyActiveServerAccount(claims, lang);
    if (!activeCheck.ok) {
      res.status(activeCheck.status).json(activeCheck);
      return;
    }
    const rawPhone = typeof req.body?.phone === "string" ? req.body.phone.trim() : "";
    const curPhone = claims.id === "legacy-super-admin"
      ? String(workspaceStore.adminProfile?.phone || "").trim()
      : String(activeCheck.acc?.phone || "").trim();
    const isAlreadyPhoneVerified = claims.id === "legacy-super-admin"
      ? Boolean(workspaceStore.adminPhoneVerified)
      : Boolean(activeCheck.acc?.phoneVerified);
    const targetPhone = (rawPhone || curPhone).replace(/[^\d+]/g, "").slice(0, 20);
    const digits = targetPhone.replace(/\D/g, "");
    const curDigits = curPhone.replace(/\D/g, "");
    if (digits.length < 10 || digits.length > 15) {
      res.status(400).json({ error: tSrv(lang, "সঠিক মোবাইল নম্বর দিন (যেমন: 017XXXXXXXX)।", "Enter a valid mobile number (e.g. 017XXXXXXXX).") });
      return;
    }
    if (isAlreadyPhoneVerified && curDigits && digits === curDigits) {
      res.status(400).json({
        alreadyVerified: true,
        error: tSrv(lang, "✅ আপনার এই মোবাইল নম্বর আগেই ভেরিফাইড করা আছে — পুনরায় ভেরিফাই করার প্রয়োজন নেই।", "✅ This mobile number is already verified."),
      });
      return;
    }
    const now = Date.now();
    if (claims.id === "legacy-super-admin") {
      workspaceStore.adminProfile = { ...workspaceStore.adminProfile, phone: targetPhone };
      workspaceStore.adminPhoneVerified = true;
      workspaceStore.adminPhoneVerifiedAt = now;
      persistWorkspaceStore();
      res.json({ ok: true, adminWhatsapp: getAdminWhatsappNumber(), account: buildSuperAdminAccountPayload() });
      return;
    }
    const acc = activeCheck.acc!;
    if (targetPhone !== String(acc.phone || "").trim()) {
      acc.phone = targetPhone;
      acc.phoneVerified = false;
      acc.phoneVerifiedAt = 0;
    }
    acc.phoneVerifyRequestedAt = now;
    acc.updatedAt = now;
    persistWorkspaceStore();
    res.json({ ok: true, adminWhatsapp: getAdminWhatsappNumber(), account: sanitizeAccountForClient(acc) });
  });

  app.post("/api/auth/verify-phone/confirm", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "অনুমতি নেই।", "Unauthorized.") });
      return;
    }
    const activeCheck = verifyActiveServerAccount(claims, lang);
    if (!activeCheck.ok) {
      res.status(activeCheck.status).json(activeCheck);
      return;
    }
    const code = String(req.body?.code || "").replace(/\s+/g, "");
    const cKey = `${claims.id}:phone`;
    const chal = workspaceStore.verificationChallenges?.[cKey];
    if (!chal || Date.now() > chal.exp) {
      if (workspaceStore.verificationChallenges && chal) {
        delete workspaceStore.verificationChallenges[cKey];
        persistWorkspaceStore();
      }
      res.status(400).json({ error: tSrv(lang, "কোডটির মেয়াদ শেষ বা পাঠানো হয়নি — আবার কোড পাঠান।", "Verification code expired or missing — request a new code.") });
      return;
    }
    if (chal.attempts >= 5) {
      delete workspaceStore.verificationChallenges![cKey];
      persistWorkspaceStore();
      res.status(429).json({ error: tSrv(lang, "অনেকবার ভুল কোড দিয়েছেন — নতুন কোড পাঠান।", "Too many wrong attempts — request a new code.") });
      return;
    }
    const expectedHash = hashVerificationOtp(claims.id, "phone", chal.target, code);
    if (!/^\d{6}$/.test(code) || !timingSafeStrEqual(expectedHash, chal.codeHash)) {
      chal.attempts += 1;
      persistWorkspaceStore();
      res.status(400).json({ error: tSrv(lang, "৬ সংখ্যার মোবাইল কোডটি সঠিক নয়।", "Invalid 6-digit SMS verification code.") });
      return;
    }
    delete workspaceStore.verificationChallenges![cKey];
    const now = Date.now();
    if (claims.id === "legacy-super-admin") {
      workspaceStore.adminProfile = { ...workspaceStore.adminProfile, phone: chal.target };
      workspaceStore.adminPhoneVerified = true;
      workspaceStore.adminPhoneVerifiedAt = now;
      persistWorkspaceStore();
      res.json({ ok: true, account: buildSuperAdminAccountPayload() });
      return;
    }
    const acc = activeCheck.acc!;
    acc.phone = chal.target;
    acc.phoneVerified = true;
    acc.phoneVerifiedAt = now;
    acc.updatedAt = now;
    persistWorkspaceStore();
    res.json({ ok: true, account: sanitizeAccountForClient(acc) });
  });

  app.post("/api/superadmin/users/:userId/verify-contact", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: tSrv(lang, "শুধু সুপার অ্যাডমিন এটি করতে পারবেন।", "Only Super Admin can perform this action.") });
      return;
    }
    const uidTarget = String(req.params.userId || "");
    const channel = req.body?.channel === "phone" ? "phone" : "email";
    const verified = req.body?.verified !== false;
    const now = Date.now();
    if (uidTarget === "legacy-super-admin") {
      if (channel === "email") {
        workspaceStore.adminEmailVerified = verified;
        workspaceStore.adminEmailVerifiedAt = verified ? now : 0;
      } else {
        workspaceStore.adminPhoneVerified = verified;
        workspaceStore.adminPhoneVerifiedAt = verified ? now : 0;
      }
      persistWorkspaceStore();
      res.json({ ok: true, account: buildSuperAdminAccountPayload() });
      return;
    }
    const acc = workspaceStore.accounts.find((a) => a.id === uidTarget);
    if (!acc) {
      res.status(404).json({ error: tSrv(lang, "ইউজার পাওয়া যায়নি।", "User not found.") });
      return;
    }
    if (channel === "email") {
      acc.emailVerified = verified;
      acc.emailVerifiedAt = verified ? now : 0;
    } else {
      acc.phoneVerified = verified;
      acc.phoneVerifiedAt = verified ? now : 0;
      if (verified) acc.phoneVerifyRequestedAt = 0;
    }
    acc.updatedAt = now;
    persistWorkspaceStore();
    res.json({ ok: true, account: sanitizeAccountForClient(acc) });
  });

  app.post("/api/superadmin/users/:userId/reset-2fa", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: tSrv(lang, "শুধু সুপার অ্যাডমিন অন্যের 2FA রিসেট করতে পারবেন।", "Only Super Admin can reset user 2FA.") });
      return;
    }
    const acc = workspaceStore.accounts.find((a) => a.id === String(req.params.userId || ""));
    if (!acc) {
      res.status(404).json({ error: tSrv(lang, "ইউজার পাওয়া যায়নি।", "User not found.") });
      return;
    }
    acc.twoFactor = undefined;
    acc.updatedAt = Date.now();
    persistWorkspaceStore();
    res.json({ ok: true, account: sanitizeAccountForClient(acc) });
  });

  app.get("/api/referrals/me", (req, res) => {
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const acc = workspaceStore.accounts.find((a) => a.id === claims.id);
    const code = acc?.referralCode || (acc ? generateReferralCode(acc.userNumber, acc.username) : "ADMIN");
    if (acc && !acc.referralCode) {
      acc.referralCode = code;
      persistWorkspaceStore();
    }
    const logs = (workspaceStore.saasReferrals || []).filter((r) => r.referrerId === claims.id);
    const rewarded = logs.filter((r) => r.status === "rewarded");
    res.json({
      ok: true,
      referralCode: code,
      referralBonusDays: Math.max(0, Number(workspaceStore.subscriptionConfig?.referralBonusDays ?? 7)),
      totalSignups: logs.length,
      rewardedCount: rewarded.length,
      totalBonusDays: rewarded.reduce((s, r) => s + Number(r.bonusDays || 0), 0),
      referrals: logs.map((r) => ({
        id: r.id,
        referredName: r.referredName,
        referredUsername: r.referredUsername,
        status: r.status,
        bonusDays: r.bonusDays,
        triggerPlan: r.triggerPlan || "",
        time: r.time,
      })),
    });
  });

  app.get("/api/superadmin/saas-referrals", (req, res) => {
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    res.json({
      ok: true,
      referralBonusDays: Math.max(0, Number(workspaceStore.subscriptionConfig?.referralBonusDays ?? 7)),
      saasReferrals: workspaceStore.saasReferrals || [],
    });
  });

  app.post("/api/superadmin/saas-referrals/:id/grant", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    const logItem = (workspaceStore.saasReferrals || []).find((r) => r.id === String(req.params.id || ""));
    if (!logItem) {
      res.status(404).json({ error: tSrv(lang, "রেফারেল রেকর্ড পাওয়া যায়নি।", "Referral record not found.") });
      return;
    }
    if (logItem.status === "rewarded") {
      res.status(400).json({ error: tSrv(lang, "এই রেফারেল বোনাস আগেই দেওয়া হয়েছে।", "Referral reward already granted.") });
      return;
    }
    const bonusDays = Math.max(1, Math.min(90, Math.round(Number(req.body?.bonusDays) || Number(workspaceStore.subscriptionConfig?.referralBonusDays ?? 7) || 7)));
    const refAcc = workspaceStore.accounts.find((a) => a.id === logItem.referrerId);
    const kidAcc = workspaceStore.accounts.find((a) => a.id === logItem.referredId);
    if (refAcc && refAcc.status !== "suspended" && refAcc.role !== "super_admin") {
      const refBase = refAcc.expiryDate && refAcc.expiryDate >= todayUtcStr() ? refAcc.expiryDate : todayUtcStr();
      if (String(refAcc.plan || "").toLowerCase() !== "lifetime" || refAcc.expiryDate) {
        refAcc.expiryDate = addDaysUtc(refBase, bonusDays);
      }
      refAcc.updatedAt = Date.now();
    }
    if (kidAcc) kidAcc.referralRewarded = true;
    logItem.status = "rewarded";
    logItem.bonusDays = bonusDays;
    logItem.triggerPlan = logItem.triggerPlan || "Manual Super Admin Grant";
    logItem.rewardedAt = Date.now();
    persistWorkspaceStore();
    res.json({ ok: true, referral: logItem, saasReferrals: workspaceStore.saasReferrals });
  });

  // Safely paginate Meta Graph API responses (strictly pinned to https://graph.facebook.com)
  async function fetchAllMetaPages(firstUrl: URL, maxPages = 6): Promise<{ ok: boolean; status: number; data: Array<Record<string, unknown>>; error?: string }> {
    const out: Array<Record<string, unknown>> = [];
    let nextHref: string | null = firstUrl.toString();
    let lastStatus = 200;
    for (let page = 0; page < maxPages && nextHref; page++) {
      let parsed: URL;
      try {
        parsed = new URL(nextHref);
      } catch {
        break;
      }
      if (parsed.protocol !== "https:" || parsed.hostname !== "graph.facebook.com") break;
      const fbRes = await fetch(parsed.toString(), { method: "GET" });
      lastStatus = fbRes.status;
      const body = await fbRes.json().catch(() => ({})) as { data?: Array<Record<string, unknown>>; paging?: { next?: string }; error?: { message?: string; code?: number; error_subcode?: number } };
      if (!fbRes.ok || body.error) {
        if (page === 0) {
          const code = Number(body.error?.code || 0);
          const rawMsg = body.error?.message || "Meta Graph API error";
          let friendly = rawMsg;
          if (code === 190) friendly = `Meta Token-এর মেয়াদ শেষ বা সঠিক নয় (${rawMsg})। সেটিংস থেকে নতুন Token দিন।`;
          else if (code === 10 || code === 200) friendly = `Meta Token-এ ads_read / অ্যাকাউন্ট পারমিশন নেই (${rawMsg})।`;
          else if (code === 4 || code === 17 || code === 80004) friendly = `Meta API-তে সাময়িক লিমিট হয়েছে (${rawMsg})। ১-২ মিনিট পর আবার চেষ্টা করুন।`;
          return { ok: false, status: lastStatus, data: [], error: friendly };
        }
        break;
      }
      if (Array.isArray(body.data)) out.push(...body.data);
      nextHref = (body.paging && typeof body.paging.next === "string" && body.paging.next.trim()) ? body.paging.next.trim() : null;
    }
    return { ok: true, status: lastStatus, data: out };
  }

  // Discover all Meta Ad Accounts accessible by the configured META_ACCESS_TOKEN
  app.post("/api/meta/adaccounts", async (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "অনুমতি নেই। আগে লগইন করুন।", "Unauthorized. Please log in first.") });
      return;
    }
    const activeCheck = verifyActiveServerAccount(claims, lang);
    if (!activeCheck.ok) {
      res.status(activeCheck.status).json(activeCheck);
      return;
    }
    const token = (typeof req.body?.metaToken === "string" && req.body.metaToken.trim()) || process.env.META_ACCESS_TOKEN || "";
    if (!token) {
      res.status(400).json({ error: tSrv(lang, "Meta API Access Token সেট নেই। এজেন্সি সেটিংসে Meta Token যুক্ত করুন।", "Meta API Access Token is not set. Add your Meta Token in Agency Settings.") });
      return;
    }
    try {
      const url = new URL("https://graph.facebook.com/v21.0/me/adaccounts");
      url.searchParams.set("fields", "id,account_id,name,account_status,balance,spend_cap,amount_spent,currency,business{name}");
      url.searchParams.set("limit", "100");
      url.searchParams.set("access_token", token);
      const paged = await fetchAllMetaPages(url, 6);
      if (!paged.ok) {
        res.status(paged.status >= 400 ? paged.status : 502).json({ error: paged.error || "Meta Graph API error" });
        return;
      }
      const statusMap: Record<number, string> = { 1: "Active", 2: "Disabled", 3: "Payment Hold", 7: "Restricted", 9: "Restricted" };
      const seenAcc = new Set<string>();
      const accounts = paged.data.map((a) => ({
        adId: String(a.id || (a.account_id ? `act_${a.account_id}` : "")),
        name: String(a.name || `Meta Account ${a.account_id || ""}`).trim(),
        bm: String((a.business as { name?: string } | undefined)?.name || "").trim(),
        status: statusMap[Number(a.account_status)] || "Active",
        unpaid: Number((Number(a.balance || 0) / 100).toFixed(2)),
        amountSpent: Number((Number(a.amount_spent || 0) / 100).toFixed(2)),
        currency: String(a.currency || "USD").toUpperCase(),
      })).filter((a) => {
        if (!a.adId || seenAcc.has(a.adId)) return false;
        seenAcc.add(a.adId);
        return true;
      });
      res.json({ ok: true, accounts });
    } catch (err: unknown) {
      res.status(502).json({ error: err instanceof Error ? err.message : tSrv(lang, "Meta API সংযোগ ব্যর্থ।", "Meta API connection failed.") });
    }
  });

  // Live Meta Marketing API Insights Proxy (strictly pinned to graph.facebook.com)
  app.post("/api/meta/sync", async (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "অনুমতি নেই। আগে লগইন করুন।", "Unauthorized. Please log in first.") });
      return;
    }
    const activeCheck = verifyActiveServerAccount(claims, lang);
    if (!activeCheck.ok) {
      res.status(activeCheck.status).json(activeCheck);
      return;
    }
    const rawAccount = String(req.body?.adAccountId || "").trim().replace(/[^a-zA-Z0-9_]/g, "");
    if (!rawAccount) {
      res.status(400).json({ error: tSrv(lang, "সঠিক Meta Ad Account ID দিন (যেমন: act_1234567890)।", "Enter a valid Meta Ad Account ID (e.g., act_1234567890).") });
      return;
    }
    const adAccountId = rawAccount.startsWith("act_") ? rawAccount : `act_${rawAccount}`;
    const allowedPresets = new Set(["today", "yesterday", "last_7d", "last_30d", "this_month", "maximum", "custom"]);
    const rawPreset = String(req.body?.datePreset || "today");
    const datePreset = allowedPresets.has(rawPreset) ? rawPreset : "today";
    const dateRe = /^\d{4}-\d{2}-\d{2}$/;
    const rawSince = String(req.body?.since || "").trim();
    const rawUntil = String(req.body?.until || "").trim();
    const useCustomRange = datePreset === "custom" && dateRe.test(rawSince) && dateRe.test(rawUntil) && rawSince <= rawUntil;
    const rawCutoffFrom = String(req.body?.cutoffFrom || "").trim();
    const rawCutoffTo = String(req.body?.cutoffTo || "").trim();
    const cutoffFrom = dateRe.test(rawCutoffFrom) ? rawCutoffFrom : "";
    const cutoffTo = dateRe.test(rawCutoffTo) ? rawCutoffTo : "";
    const strictCutoff = req.body?.strictCutoff !== false;
    const effectivePreset = datePreset === "custom" ? "today" : datePreset;
    const activeOnly = Boolean(req.body?.activeOnly);
    const withSpendOnly = Boolean(req.body?.withSpendOnly);
    const token = (typeof req.body?.metaToken === "string" && req.body.metaToken.trim()) || process.env.META_ACCESS_TOKEN || "";
    if (!token) {
      res.status(400).json({ error: tSrv(lang, "Meta API Access Token সেট নেই। এজেন্সি সেটিংসে Meta Token যুক্ত করুন।", "Meta API Access Token is not set. Add your Meta Token in Agency Settings.") });
      return;
    }

    const rawClientToday = String(req.body?.clientToday || "").trim();
    const utcToday = new Date().toISOString().slice(0, 10);
    const bdToday = new Date(Date.now() + 6 * 3600000).toISOString().slice(0, 10);
    const srvToday = dateRe.test(rawClientToday) ? rawClientToday : (bdToday > utcToday ? bdToday : utcToday);
    const rawTzMin = Number(req.body?.clientTzOffsetMin);
    const clientTzMin = Number.isFinite(rawTzMin) && rawTzMin >= -720 && rawTzMin <= 840 ? Math.round(rawTzMin) : 360;
    const formatMetaTimeToIsoDate = (raw: unknown, fallbackTzMin = clientTzMin): string => {
      const s = String(raw || "").trim();
      if (!s) return "";
      if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
      const ms = Date.parse(s);
      if (!Number.isFinite(ms)) return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : "";
      return new Date(ms + fallbackTzMin * 60000).toISOString().slice(0, 10);
    };
    const trackedCampSet = new Set<string>(
      Array.isArray(req.body?.trackedCampaignIds)
        ? (req.body.trackedCampaignIds as unknown[]).map((x) => String(x || "").trim()).filter((x) => /^\d{5,30}$/.test(x)).slice(0, 300)
        : []
    );
    const includeLifetimeSpend = Boolean(req.body?.includeLifetimeSpend) && effectivePreset !== "maximum" && !useCustomRange && !cutoffFrom && !cutoffTo;
    const shiftIsoDays = (baseIso: string, delta: number) => {
      const d = new Date(`${baseIso}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + delta);
      return d.toISOString().slice(0, 10);
    };
    let insTimeRange: { since: string; until: string } | null = null;
    let emptyRangeByCutoff = false;
    if (useCustomRange) {
      insTimeRange = { since: rawSince, until: rawUntil };
    } else if (cutoffFrom || cutoffTo) {
      if (effectivePreset === "today" && !cutoffTo && (!cutoffFrom || cutoffFrom >= srvToday)) {
        // Keep native Meta date_preset=today when cutoffFrom is today & cutoffTo is blank (avoids US-vs-BD timezone empty insights)
        if (cutoffFrom && cutoffFrom > srvToday) emptyRangeByCutoff = true;
      } else {
        const presetSince = effectivePreset === "today"
          ? srvToday
          : effectivePreset === "yesterday"
            ? shiftIsoDays(srvToday, -1)
            : effectivePreset === "last_7d"
              ? shiftIsoDays(srvToday, -6)
              : effectivePreset === "last_30d"
                ? shiftIsoDays(srvToday, -29)
                : effectivePreset === "this_month"
                  ? `${srvToday.slice(0, 8)}01`
                  : "2015-01-01";
        const presetUntil = effectivePreset === "yesterday" ? shiftIsoDays(srvToday, -1) : srvToday;
        const effSince = cutoffFrom && cutoffFrom > presetSince ? cutoffFrom : presetSince;
        const effUntil = cutoffTo && cutoffTo < presetUntil ? cutoffTo : presetUntil;
        if (effSince <= effUntil) insTimeRange = { since: effSince, until: effUntil };
        else emptyRangeByCutoff = true;
      }
    }

    try {
      const insUrl = new URL(`https://graph.facebook.com/v21.0/${encodeURIComponent(adAccountId)}/insights`);
      insUrl.searchParams.set("level", "campaign");
      if (insTimeRange) {
        insUrl.searchParams.set("time_range", JSON.stringify(insTimeRange));
      } else {
        insUrl.searchParams.set("date_preset", effectivePreset);
      }
      insUrl.searchParams.set("fields", "campaign_id,campaign_name,objective,spend,impressions,reach,clicks,inline_link_clicks,actions,action_values,date_start,date_stop");
      insUrl.searchParams.set("limit", "200");
      insUrl.searchParams.set("access_token", token);

      const accUrl = new URL(`https://graph.facebook.com/v21.0/${encodeURIComponent(adAccountId)}`);
      accUrl.searchParams.set("fields", "id,name,account_status,balance,amount_spent,spend_cap,currency,timezone_offset_hours_utc,timezone_name");
      accUrl.searchParams.set("access_token", token);

      const campUrl = new URL(`https://graph.facebook.com/v21.0/${encodeURIComponent(adAccountId)}/campaigns`);
      campUrl.searchParams.set("fields", "id,name,objective,status,effective_status,daily_budget,lifetime_budget,start_time,stop_time,created_time");
      campUrl.searchParams.set("effective_status", JSON.stringify(["ACTIVE", "PAUSED", "PENDING_REVIEW", "DISAPPROVED", "PREAPPROVED", "PENDING_BILLING_INFO", "CAMPAIGN_PAUSED", "ARCHIVED", "ADSET_PAUSED", "IN_PROCESS", "WITH_ISSUES"]));
      campUrl.searchParams.set("limit", "200");
      campUrl.searchParams.set("access_token", token);

      const adsetUrl = new URL(`https://graph.facebook.com/v21.0/${encodeURIComponent(adAccountId)}/adsets`);
      adsetUrl.searchParams.set("fields", "campaign_id,status,effective_status,optimization_goal,promoted_object,start_time,end_time");
      adsetUrl.searchParams.set("limit", "200");
      adsetUrl.searchParams.set("access_token", token);

      const adsUrl = new URL(`https://graph.facebook.com/v21.0/${encodeURIComponent(adAccountId)}/ads`);
      adsUrl.searchParams.set("fields", "campaign_id,status,effective_status,issues_info,creative{id,effective_object_story_id,object_story_id,actor_id,video_id,instagram_permalink_url,object_url,link_url,thumbnail_url,image_url,object_story_spec,asset_feed_spec}");
      adsUrl.searchParams.set("effective_status", JSON.stringify(["ACTIVE", "PAUSED", "PENDING_REVIEW", "DISAPPROVED", "PREAPPROVED", "PENDING_BILLING_INFO", "CAMPAIGN_PAUSED", "ARCHIVED", "ADSET_PAUSED", "IN_PROCESS", "WITH_ISSUES"]));
      adsUrl.searchParams.set("limit", "200");
      adsUrl.searchParams.set("access_token", token);

      const pagesUrl = new URL(`https://graph.facebook.com/v21.0/${encodeURIComponent(adAccountId)}/promote_pages`);
      pagesUrl.searchParams.set("fields", "id,name,link,username");
      pagesUrl.searchParams.set("limit", "200");
      pagesUrl.searchParams.set("access_token", token);

      const insLifeUrl = includeLifetimeSpend
        ? (() => {
            const u = new URL(`https://graph.facebook.com/v21.0/${encodeURIComponent(adAccountId)}/insights`);
            u.searchParams.set("level", "campaign");
            u.searchParams.set("date_preset", "maximum");
            u.searchParams.set("fields", "campaign_id,spend");
            u.searchParams.set("limit", "200");
            u.searchParams.set("access_token", token);
            return u;
          })()
        : null;

      const [insResSettled, accResSettled, campResSettled, adsetResSettled, adsResSettled, pagesResSettled, insLifeSettled] = await Promise.allSettled([
        emptyRangeByCutoff ? Promise.resolve({ ok: true, status: 200, data: [] as Array<Record<string, unknown>>, error: undefined as string | undefined }) : fetchAllMetaPages(insUrl, 10),
        fetch(accUrl.toString(), { method: "GET" }),
        fetchAllMetaPages(campUrl, 10),
        fetchAllMetaPages(adsetUrl, 10),
        fetchAllMetaPages(adsUrl, 10),
        fetchAllMetaPages(pagesUrl, 2),
        insLifeUrl ? fetchAllMetaPages(insLifeUrl, 10) : Promise.resolve({ ok: false, status: 200, data: [] as Array<Record<string, unknown>> }),
      ]);

      const syncWarnings: string[] = [];

      // Fallback: if /campaigns rejected effective_status filter or returned empty, fetch all campaigns without filter
      let campPaged = (campResSettled.status === "fulfilled" && campResSettled.value.ok) ? campResSettled.value : null;
      if (!campPaged || campPaged.data.length === 0) {
        const campFallbackUrl = new URL(`https://graph.facebook.com/v21.0/${encodeURIComponent(adAccountId)}/campaigns`);
        campFallbackUrl.searchParams.set("fields", "id,name,objective,status,effective_status,daily_budget,lifetime_budget,start_time,stop_time,created_time");
        campFallbackUrl.searchParams.set("limit", "200");
        campFallbackUrl.searchParams.set("access_token", token);
        const fbCamp = await fetchAllMetaPages(campFallbackUrl, 10).catch(() => null);
        if (fbCamp?.ok && (!campPaged || fbCamp.data.length > campPaged.data.length)) campPaged = fbCamp;
      }
      if (!campPaged) syncWarnings.push("campaigns_failed");

      // Fallback: if /adsets rejected promoted_object, retry with schedule & optimization_goal
      let adsetPaged = (adsetResSettled.status === "fulfilled" && adsetResSettled.value.ok) ? adsetResSettled.value : null;
      if (!adsetPaged) {
        const adsetFbUrl = new URL(`https://graph.facebook.com/v21.0/${encodeURIComponent(adAccountId)}/adsets`);
        adsetFbUrl.searchParams.set("fields", "campaign_id,status,effective_status,optimization_goal,start_time,end_time");
        adsetFbUrl.searchParams.set("limit", "200");
        adsetFbUrl.searchParams.set("access_token", token);
        const fbAdsets = await fetchAllMetaPages(adsetFbUrl, 10).catch(() => null);
        if (fbAdsets?.ok) adsetPaged = fbAdsets;
      }
      if (!adsetPaged) syncWarnings.push("adsets_failed");

      // Fallback: if /ads rejected issues_info or effective_status filter, preserve creative page/link fields
      let adsPaged = (adsResSettled.status === "fulfilled" && adsResSettled.value.ok) ? adsResSettled.value : null;
      if (!adsPaged) {
        const adsFallbackUrl = new URL(`https://graph.facebook.com/v21.0/${encodeURIComponent(adAccountId)}/ads`);
        adsFallbackUrl.searchParams.set("fields", "campaign_id,status,effective_status,creative{id,effective_object_story_id,object_story_id,actor_id,video_id,instagram_permalink_url,object_url,link_url,thumbnail_url,image_url,object_story_spec,asset_feed_spec}");
        adsFallbackUrl.searchParams.set("limit", "200");
        adsFallbackUrl.searchParams.set("access_token", token);
        const fbAds = await fetchAllMetaPages(adsFallbackUrl, 10).catch(() => null);
        if (fbAds?.ok) adsPaged = fbAds;
      }
      if (!adsPaged) {
        const adsMinUrl = new URL(`https://graph.facebook.com/v21.0/${encodeURIComponent(adAccountId)}/ads`);
        adsMinUrl.searchParams.set("fields", "campaign_id,status,effective_status,creative{id,effective_object_story_id,object_story_id,actor_id,video_id,thumbnail_url,image_url,object_story_spec}");
        adsMinUrl.searchParams.set("limit", "200");
        adsMinUrl.searchParams.set("access_token", token);
        const fbAdsMin = await fetchAllMetaPages(adsMinUrl, 10).catch(() => null);
        if (fbAdsMin?.ok) adsPaged = fbAdsMin;
      }
      if (!adsPaged) syncWarnings.push("ads_failed");

      // Fallback: if /insights rejected extended fields (objective/reach/inline_link_clicks), retry with core fields
      let insPaged = (insResSettled.status === "fulfilled" && insResSettled.value.ok) ? insResSettled.value : null;
      if (!insPaged) {
        const insFallbackUrl = new URL(`https://graph.facebook.com/v21.0/${encodeURIComponent(adAccountId)}/insights`);
        insFallbackUrl.searchParams.set("level", "campaign");
        if (insTimeRange) {
          insFallbackUrl.searchParams.set("time_range", JSON.stringify(insTimeRange));
        } else {
          insFallbackUrl.searchParams.set("date_preset", effectivePreset);
        }
        insFallbackUrl.searchParams.set("fields", "campaign_id,campaign_name,spend,impressions,clicks,actions,action_values,date_start,date_stop");
        insFallbackUrl.searchParams.set("limit", "200");
        insFallbackUrl.searchParams.set("access_token", token);
        const fbIns = await fetchAllMetaPages(insFallbackUrl, 10).catch(() => null);
        if (fbIns?.ok) insPaged = fbIns;
      }
      if (!insPaged) {
        if (campPaged && campPaged.ok && campPaged.data.length > 0) {
          insPaged = { ok: true, status: 200, data: [] };
        } else {
          const errVal = insResSettled.status === "fulfilled" ? insResSettled.value : null;
          res.status(errVal && errVal.status >= 400 ? errVal.status : 502).json({ error: errVal?.error || "Meta Graph API insights request failed" });
          return;
        }
      }

      const accStatusMap: Record<number, string> = { 1: "Active", 2: "Disabled", 3: "Payment Hold", 7: "Restricted", 9: "Restricted" };
      let accountSummary: { adId: string; name: string; status: string; unpaid: number; amountSpent: number; spendCap: number; currency: string } | null = null;
      if (accResSettled.status === "fulfilled" && accResSettled.value.ok) {
        const aData = await accResSettled.value.json().catch(() => null) as Record<string, unknown> | null;
        if (aData && !aData.error) {
          accountSummary = {
            adId: String(aData.id || adAccountId),
            name: String(aData.name || adAccountId).trim(),
            status: accStatusMap[Number(aData.account_status)] || "Active",
            unpaid: Number((Number(aData.balance || 0) / 100).toFixed(2)),
            amountSpent: Number((Number(aData.amount_spent || 0) / 100).toFixed(2)),
            spendCap: Number((Number(aData.spend_cap || 0) / 100).toFixed(2)),
            currency: String(aData.currency || "USD").toUpperCase(),
          };
        }
      }

      const pageMetaById = new Map<string, { name: string; link: string; username: string }>();
      const storePageMeta = (p: Record<string, unknown>) => {
        const pid = String(p.id || "").trim();
        if (!pid) return;
        const prev = pageMetaById.get(pid);
        pageMetaById.set(pid, {
          name: String(p.name || prev?.name || "").trim(),
          link: String(p.link || prev?.link || "").trim(),
          username: String(p.username || prev?.username || "").trim(),
        });
      };
      if (pagesResSettled.status === "fulfilled" && pagesResSettled.value.ok) {
        pagesResSettled.value.data.forEach(storePageMeta);
      }

      type CampAssets = { pageIds: Set<string>; pageNames: Set<string>; pageLinks: Set<string>; postIds: Set<string>; videoIds: Set<string>; creativeUrls: Set<string>; thumbnailUrl: string };
      const assetsByCampId = new Map<string, CampAssets>();
      const ensureAssets = (cid: string): CampAssets => {
        let a = assetsByCampId.get(cid);
        if (!a) {
          a = { pageIds: new Set(), pageNames: new Set(), pageLinks: new Set(), postIds: new Set(), videoIds: new Set(), creativeUrls: new Set(), thumbnailUrl: "" };
          assetsByCampId.set(cid, a);
        }
        return a;
      };
      const addPageMetaToAsset = (a: CampAssets, pid: string, pm: { name: string; link: string; username: string }) => {
        if (pm.name) a.pageNames.add(pm.name);
        if (pm.link) a.pageLinks.add(pm.link);
        if (pm.username) a.pageLinks.add(`https://www.facebook.com/${pm.username}`);
        if (/^\d{5,}$/.test(pid)) a.pageLinks.add(`https://www.facebook.com/${pid}`);
      };
      const addPageAsset = (cid: string, rawPid: unknown) => {
        const pid = String(rawPid || "").trim();
        if (!pid) return;
        const a = ensureAssets(cid);
        a.pageIds.add(pid);
        const pm = pageMetaById.get(pid);
        if (pm) addPageMetaToAsset(a, pid, pm);
        else if (/^\d{5,}$/.test(pid)) a.pageLinks.add(`https://www.facebook.com/${pid}`);
      };
      const addCreativeUrl = (a: CampAssets, raw: unknown) => {
        const u = String(raw || "").trim();
        if (u && /^https?:\/\//i.test(u)) a.creativeUrls.add(u);
      };
      const creativeIdByCamp = new Map<string, string>();
      const storyIdByCamp = new Map<string, string>();
      const isTinyFbThumb = (u: string) => /[/_](?:p|s)64x64(?:[/_?.]|$)|safe_image\.php\?[^#]*&w=64\b/i.test(u);
      const setThumbnailUrl = (a: CampAssets, raw: unknown) => {
        const u = String(raw || "").trim();
        if (!u || !/^https?:\/\//i.test(u)) return;
        if (!a.thumbnailUrl) {
          a.thumbnailUrl = u;
          return;
        }
        // Upgrade tiny 64x64 thumbnail to full-res URL when available
        if (isTinyFbThumb(a.thumbnailUrl) && !isTinyFbThumb(u)) {
          a.thumbnailUrl = u;
        }
      };

      const optGoalByCampId = new Map<string, string>();
      type AdsetSchedInfo = { startRaw: string; startDate: string; endRaw: string; endDate: string; latestEndMs: number; hasOpenEnded: boolean; count: number; endedCount: number };
      const adsetSchedByCampId = new Map<string, AdsetSchedInfo>();
      if (adsetPaged && adsetPaged.ok) {
        adsetPaged.data.forEach((a) => {
          const cid = String(a.campaign_id || "").trim();
          if (!cid) return;
          const goal = String(a.optimization_goal || "").trim().toUpperCase();
          if (goal && !optGoalByCampId.has(cid)) {
            optGoalByCampId.set(cid, goal);
          }
          const stRaw = a.start_time ? String(a.start_time).trim() : "";
          const stDate = formatMetaTimeToIsoDate(stRaw);
          const enRaw = a.end_time ? String(a.end_time).trim() : "";
          const enDate = formatMetaTimeToIsoDate(enRaw);
          const enMs = enRaw ? Date.parse(enRaw) : NaN;
          const adsetEff = String(a.effective_status || a.status || "").trim().toUpperCase();
          const cur = adsetSchedByCampId.get(cid) || { startRaw: "", startDate: "", endRaw: "", endDate: "", latestEndMs: 0, hasOpenEnded: false, count: 0, endedCount: 0 };
          cur.count += 1;
          if (!enRaw) {
            cur.hasOpenEnded = true;
          } else if (Number.isFinite(enMs) && enMs > cur.latestEndMs) {
            cur.latestEndMs = enMs;
          }
          if (["ARCHIVED", "DELETED", "COMPLETED"].includes(adsetEff) || (Number.isFinite(enMs) && enMs > 0 && enMs <= Date.now())) {
            cur.endedCount += 1;
          }
          if (stDate && (!cur.startDate || stDate < cur.startDate)) {
            cur.startDate = stDate;
            cur.startRaw = stRaw;
          }
          if (enDate && (!cur.endDate || enDate > cur.endDate)) {
            cur.endDate = enDate;
            cur.endRaw = enRaw;
          }
          adsetSchedByCampId.set(cid, cur);
          const prom = (a.promoted_object && typeof a.promoted_object === "object") ? (a.promoted_object as Record<string, unknown>) : null;
          if (prom?.page_id) addPageAsset(cid, prom.page_id);
        });
      }

      const adHealthByCampId = new Map<string, { activeAds: number; disapprovedAds: number; withIssuesAds: number; reasons: Set<string> }>();
      const ensureAdHealth = (cid: string) => {
        let h = adHealthByCampId.get(cid);
        if (!h) {
          h = { activeAds: 0, disapprovedAds: 0, withIssuesAds: 0, reasons: new Set() };
          adHealthByCampId.set(cid, h);
        }
        return h;
      };
      if (adsPaged && adsPaged.ok) {
        adsPaged.data.forEach((ad) => {
          const cid = String(ad.campaign_id || "").trim();
          if (!cid) return;
          const adEff = String(ad.effective_status || ad.status || "").trim().toUpperCase();
          const h = ensureAdHealth(cid);
          if (adEff === "ACTIVE") h.activeAds += 1;
          else if (adEff === "DISAPPROVED") h.disapprovedAds += 1;
          else if (adEff === "WITH_ISSUES") h.withIssuesAds += 1;
          if (Array.isArray(ad.issues_info)) {
            ad.issues_info.forEach((iss: unknown) => {
              if (!iss || typeof iss !== "object") return;
              const rec = iss as Record<string, unknown>;
              const msg = String(rec.error_summary || rec.error_message || rec.level || "").trim();
              if (msg) h.reasons.add(msg.slice(0, 140));
            });
          }
          const cr = (ad.creative && typeof ad.creative === "object") ? (ad.creative as Record<string, unknown>) : null;
          if (!cr) return;
          const assets = ensureAssets(cid);
          if (cr.actor_id) addPageAsset(cid, cr.actor_id);
          const crId = String(cr.id || "").trim();
          if (crId && /^\d{5,30}$/.test(crId) && !creativeIdByCamp.has(cid)) creativeIdByCamp.set(cid, crId);
          const storyIds = [cr.effective_object_story_id, cr.object_story_id].map((x) => String(x || "").trim()).filter(Boolean);
          storyIds.forEach((storyId) => {
            assets.postIds.add(storyId);
            if (storyId.includes("_") && !storyIdByCamp.has(cid)) storyIdByCamp.set(cid, storyId);
            const parts = storyId.split("_");
            if (parts.length >= 2) {
              if (parts[0]) addPageAsset(cid, parts[0]);
              if (parts[1]) assets.postIds.add(parts[1]);
            }
          });
          addCreativeUrl(assets, cr.instagram_permalink_url);
          addCreativeUrl(assets, cr.object_url);
          addCreativeUrl(assets, cr.link_url);
          // Prefer full-res image_url over potentially tiny 64x64 thumbnail_url
          setThumbnailUrl(assets, cr.image_url);
          setThumbnailUrl(assets, cr.thumbnail_url);
          const directVid = String(cr.video_id || "").trim();
          if (directVid) assets.videoIds.add(directVid);

          const extractCtaLink = (obj: Record<string, unknown> | null) => {
            if (!obj) return;
            addCreativeUrl(assets, obj.link);
            const cta = (obj.call_to_action && typeof obj.call_to_action === "object") ? (obj.call_to_action as Record<string, unknown>) : null;
            const ctaVal = (cta?.value && typeof cta.value === "object") ? (cta.value as Record<string, unknown>) : null;
            addCreativeUrl(assets, ctaVal?.link);
          };

          const spec = (cr.object_story_spec && typeof cr.object_story_spec === "object") ? (cr.object_story_spec as Record<string, unknown>) : null;
          if (spec) {
            if (spec.page_id) addPageAsset(cid, spec.page_id);
            const vData = (spec.video_data && typeof spec.video_data === "object") ? (spec.video_data as Record<string, unknown>) : null;
            if (vData?.video_id) assets.videoIds.add(String(vData.video_id).trim());
            setThumbnailUrl(assets, vData?.image_url);
            extractCtaLink(vData);
            const lData = (spec.link_data && typeof spec.link_data === "object") ? (spec.link_data as Record<string, unknown>) : null;
            setThumbnailUrl(assets, lData?.picture);
            extractCtaLink(lData);
            if (Array.isArray(lData?.child_attachments)) {
              lData.child_attachments.forEach((ch) => {
                if (ch && typeof ch === "object") {
                  const rec = ch as Record<string, unknown>;
                  setThumbnailUrl(assets, rec.picture);
                  extractCtaLink(rec);
                  if (rec.video_id) assets.videoIds.add(String(rec.video_id).trim());
                }
              });
            }
            const phData = (spec.photo_data && typeof spec.photo_data === "object") ? (spec.photo_data as Record<string, unknown>) : null;
            setThumbnailUrl(assets, phData?.url);
            extractCtaLink(phData);
            const tmplData = (spec.template_data && typeof spec.template_data === "object") ? (spec.template_data as Record<string, unknown>) : null;
            setThumbnailUrl(assets, tmplData?.picture);
            extractCtaLink(tmplData);
            if (Array.isArray(tmplData?.child_attachments)) {
              tmplData.child_attachments.forEach((ch) => {
                if (ch && typeof ch === "object") {
                  const rec = ch as Record<string, unknown>;
                  setThumbnailUrl(assets, rec.picture);
                  extractCtaLink(rec);
                }
              });
            }
          }

          const feedSpec = (cr.asset_feed_spec && typeof cr.asset_feed_spec === "object") ? (cr.asset_feed_spec as Record<string, unknown>) : null;
          if (feedSpec) {
            if (Array.isArray(feedSpec.images)) {
              feedSpec.images.forEach((im) => {
                if (im && typeof im === "object") setThumbnailUrl(assets, (im as Record<string, unknown>).url);
              });
            }
            if (Array.isArray(feedSpec.videos)) {
              feedSpec.videos.forEach((v) => {
                if (v && typeof v === "object") {
                  const vr = v as Record<string, unknown>;
                  const vid = String(vr.video_id || "").trim();
                  if (vid) assets.videoIds.add(vid);
                  setThumbnailUrl(assets, vr.thumbnail_url);
                }
              });
            }
            if (Array.isArray(feedSpec.link_urls)) {
              feedSpec.link_urls.forEach((lu) => {
                if (lu && typeof lu === "object") {
                  addCreativeUrl(assets, (lu as Record<string, unknown>).website_url);
                  addCreativeUrl(assets, (lu as Record<string, unknown>).display_url);
                }
              });
            }
          }
        });
      }

      // Collect missing Page IDs whose name/link/username wasn't returned by promote_pages
      const collectMissingPageIds = () => {
        const miss = new Set<string>();
        assetsByCampId.forEach((a) => {
          a.pageIds.forEach((pid) => {
            const pm = pageMetaById.get(pid);
            if (/^\d{5,}$/.test(pid) && (!pm || (!pm.name && !pm.link && !pm.username)) && miss.size < 60) {
              miss.add(pid);
            }
          });
        });
        return miss;
      };

      let missingPageIds = collectMissingPageIds();

      // Fallback 1: check /me/accounts for pages accessible to this System User / User token
      if (missingPageIds.size > 0 || pageMetaById.size === 0) {
        const meAccUrl = new URL("https://graph.facebook.com/v21.0/me/accounts");
        meAccUrl.searchParams.set("fields", "id,name,link,username");
        meAccUrl.searchParams.set("limit", "200");
        meAccUrl.searchParams.set("access_token", token);
        const meAccPaged = await fetchAllMetaPages(meAccUrl, 2).catch(() => null);
        if (meAccPaged?.ok && meAccPaged.data.length) {
          meAccPaged.data.forEach(storePageMeta);
          assetsByCampId.forEach((a) => {
            a.pageIds.forEach((pid) => {
              const pm = pageMetaById.get(pid);
              if (pm) addPageMetaToAsset(a, pid, pm);
            });
          });
        }
        missingPageIds = collectMissingPageIds();
      }

      // Fallback 2: direct /{pageId}?fields=id,name,link,username lookup (capped at 30)
      if (missingPageIds.size > 0) {
        await Promise.allSettled([...missingPageIds].map(async (pid) => {
          const pUrl = new URL(`https://graph.facebook.com/v21.0/${encodeURIComponent(pid)}`);
          pUrl.searchParams.set("fields", "id,name,link,username");
          pUrl.searchParams.set("access_token", token);
          const pRes = await fetch(pUrl.toString(), { method: "GET" });
          if (!pRes.ok) return;
          const pData = await pRes.json().catch(() => null) as Record<string, unknown> | null;
          if (!pData || pData.error) return;
          storePageMeta(pData);
          const pm = pageMetaById.get(pid);
          if (pm && (pm.name || pm.link || pm.username)) {
            assetsByCampId.forEach((a) => {
              if (a.pageIds.has(pid)) addPageMetaToAsset(a, pid, pm);
            });
          }
        }));
      }
      if (collectMissingPageIds().size > 0) syncWarnings.push("page_meta_missing");

      // Fallback 3: resolve missing or tiny 64x64 campaign thumbnails via post full_picture, video picture, or high-res creative lookup (capped at 20)
      const campsNeedingThumb: Array<[string, CampAssets]> = [];
      assetsByCampId.forEach((a, cid) => {
        if ((!a.thumbnailUrl || isTinyFbThumb(a.thumbnailUrl)) && campsNeedingThumb.length < 20) {
          campsNeedingThumb.push([cid, a]);
        }
      });
      if (campsNeedingThumb.length > 0) {
        await Promise.allSettled(campsNeedingThumb.map(async ([cid, a]) => {
          const storyId = storyIdByCamp.get(cid);
          if (storyId) {
            const pUrl = new URL(`https://graph.facebook.com/v21.0/${encodeURIComponent(storyId)}`);
            pUrl.searchParams.set("fields", "full_picture,picture");
            pUrl.searchParams.set("access_token", token);
            const pr = await fetch(pUrl.toString(), { method: "GET" }).catch(() => null);
            if (pr?.ok) {
              const pd = await pr.json().catch(() => null) as Record<string, unknown> | null;
              if (pd && !pd.error) {
                setThumbnailUrl(a, pd.full_picture);
                setThumbnailUrl(a, pd.picture);
              }
            }
          }
          if ((!a.thumbnailUrl || isTinyFbThumb(a.thumbnailUrl)) && a.videoIds.size > 0) {
            const vid = [...a.videoIds][0];
            if (/^\d{5,30}$/.test(vid)) {
              const vUrl = new URL(`https://graph.facebook.com/v21.0/${encodeURIComponent(vid)}`);
              vUrl.searchParams.set("fields", "picture");
              vUrl.searchParams.set("access_token", token);
              const vr = await fetch(vUrl.toString(), { method: "GET" }).catch(() => null);
              if (vr?.ok) {
                const vd = await vr.json().catch(() => null) as Record<string, unknown> | null;
                if (vd && !vd.error) setThumbnailUrl(a, vd.picture);
              }
            }
          }
          if (!a.thumbnailUrl || isTinyFbThumb(a.thumbnailUrl)) {
            const crId = creativeIdByCamp.get(cid);
            if (crId) {
              const cUrl = new URL(`https://graph.facebook.com/v21.0/${encodeURIComponent(crId)}`);
              cUrl.searchParams.set("fields", "image_url,thumbnail_url");
              cUrl.searchParams.set("thumbnail_width", "256");
              cUrl.searchParams.set("thumbnail_height", "256");
              cUrl.searchParams.set("access_token", token);
              const cr = await fetch(cUrl.toString(), { method: "GET" }).catch(() => null);
              if (cr?.ok) {
                const cd = await cr.json().catch(() => null) as Record<string, unknown> | null;
                if (cd && !cd.error) {
                  setThumbnailUrl(a, cd.image_url);
                  setThumbnailUrl(a, cd.thumbnail_url);
                }
              }
            }
          }
        }));
      }

      const serializeAssets = (cid: string) => {
        const a = assetsByCampId.get(cid);
        if (!a) return { pageIds: [] as string[], pageNames: [] as string[], pageLinks: [] as string[], postIds: [] as string[], videoIds: [] as string[], creativeUrls: [] as string[], thumbnailUrl: "" };
        return {
          pageIds: [...a.pageIds].slice(0, 10),
          pageNames: [...a.pageNames].slice(0, 10),
          pageLinks: [...a.pageLinks].slice(0, 10),
          postIds: [...a.postIds].slice(0, 20),
          videoIds: [...a.videoIds].slice(0, 20),
          creativeUrls: [...a.creativeUrls].slice(0, 20),
          thumbnailUrl: a.thumbnailUrl || "",
        };
      };

      const pickActionVal = (list: Array<{ action_type?: string; value?: string }>, types: string[]) => {
        for (const t of types) {
          const hit = list.find((a) => String(a.action_type || "").toLowerCase() === t);
          if (hit) {
            const v = Number(hit.value || 0);
            if (Number.isFinite(v) && v > 0) return v;
          }
        }
        return 0;
      };

      const pickMetaResults = (
        objectiveRaw: string,
        optGoalRaw: string,
        actions: Array<{ action_type?: string; value?: string }>,
        inlineLinkClicks: number,
        reach: number,
        impressions: number
      ): { results: number; resultType: string } => {
        const obj = String(objectiveRaw || "").toUpperCase();
        const goal = String(optGoalRaw || "").toUpperCase();
        const purchases = () => pickActionVal(actions, ["omni_purchase", "offsite_conversion.fb_pixel_purchase", "purchase", "onsite_conversion.purchase"]);
        const messages = () => pickActionVal(actions, ["onsite_conversion.messaging_conversation_started_7d", "onsite_conversion.total_messaging_connection", "onsite_conversion.messaging_first_reply"]);
        const leads = () => pickActionVal(actions, ["onsite_conversion.lead_grouped", "offsite_conversion.fb_pixel_lead", "lead", "omni_complete_registration"]);
        const lpv = () => pickActionVal(actions, ["landing_page_view", "omni_landing_page_view"]);
        const linkClicks = () => inlineLinkClicks > 0 ? inlineLinkClicks : pickActionVal(actions, ["link_click"]);
        const postEng = () => pickActionVal(actions, ["post_engagement", "page_engagement"]);
        const videoViews = () => pickActionVal(actions, ["video_view"]);
        const pageLikes = () => pickActionVal(actions, ["like"]);
        const appInstalls = () => pickActionVal(actions, ["omni_app_install", "mobile_app_install", "app_install"]);
        const rsvp = () => pickActionVal(actions, ["rsvp"]);

        // 1) Ad Set optimization_goal is the exact driver of Meta Ads Manager's Results column
        if (goal === "CONVERSATIONS" || goal === "REPLIES" || goal === "MESSAGING_PURCHASE_CONVERSION") {
          return { results: messages(), resultType: "Messages" };
        }
        if (goal === "OFFSITE_CONVERSIONS" || goal === "VALUE" || goal === "CONVERSIONS") {
          const p = purchases();
          if (p > 0) return { results: p, resultType: "Purchases" };
          const l = leads();
          if (l > 0) return { results: l, resultType: "Leads" };
          const m = messages();
          if (m > 0) return { results: m, resultType: "Messages" };
          return { results: 0, resultType: "Purchases" };
        }
        if (goal === "LEAD_GENERATION" || goal === "QUALITY_LEAD") {
          const l = leads();
          if (l > 0) return { results: l, resultType: "Leads" };
          const m = messages();
          if (m > 0) return { results: m, resultType: "Messages" };
          return { results: 0, resultType: "Leads" };
        }
        if (goal === "LANDING_PAGE_VIEWS") {
          return { results: lpv(), resultType: "Landing Page Views" };
        }
        if (goal === "LINK_CLICKS" || goal === "PROFILE_VISIT" || goal === "VISIT_INSTAGRAM_PROFILE") {
          return { results: linkClicks(), resultType: "Link Clicks" };
        }
        if (goal === "POST_ENGAGEMENT") {
          return { results: postEng(), resultType: "Engagement" };
        }
        if (goal === "PAGE_LIKES") {
          return { results: pageLikes(), resultType: "Page Likes" };
        }
        if (goal === "THRUPLAY" || goal === "VIDEO_VIEWS") {
          return { results: videoViews(), resultType: "Video Views" };
        }
        if (goal === "REACH" || goal === "AD_RECALL_LIFT") {
          return { results: reach, resultType: "Reach" };
        }
        if (goal === "IMPRESSIONS") {
          return { results: impressions, resultType: "Impressions" };
        }
        if (goal === "APP_INSTALLS") {
          return { results: appInstalls(), resultType: "App Installs" };
        }
        if (goal === "EVENT_RESPONSES") {
          return { results: rsvp(), resultType: "Event Responses" };
        }

        // 2) Fallback to campaign objective when ad set optimization_goal is unavailable
        if (obj === "OUTCOME_SALES" || obj === "CONVERSIONS" || obj === "PRODUCT_CATALOG_SALES") {
          const p = purchases();
          if (p > 0) return { results: p, resultType: "Purchases" };
          const m = messages();
          if (m > 0) return { results: m, resultType: "Messages" };
          const l = leads();
          if (l > 0) return { results: l, resultType: "Leads" };
          return { results: 0, resultType: "Purchases" };
        }
        if (obj === "OUTCOME_LEADS" || obj === "LEAD_GENERATION") {
          const l = leads();
          if (l > 0) return { results: l, resultType: "Leads" };
          const m = messages();
          if (m > 0) return { results: m, resultType: "Messages" };
          return { results: 0, resultType: "Leads" };
        }
        if (obj === "MESSAGES") {
          return { results: messages(), resultType: "Messages" };
        }
        if (obj === "VIDEO_VIEWS") {
          return { results: videoViews(), resultType: "Video Views" };
        }
        if (obj === "PAGE_LIKES") {
          return { results: pageLikes(), resultType: "Page Likes" };
        }
        if (obj === "POST_ENGAGEMENT") {
          return { results: postEng(), resultType: "Engagement" };
        }
        if (obj === "EVENT_RESPONSES") {
          return { results: rsvp(), resultType: "Event Responses" };
        }
        if (obj === "OUTCOME_ENGAGEMENT") {
          const m = messages();
          if (m > 0) return { results: m, resultType: "Messages" };
          const pe = postEng();
          if (pe > 0) return { results: pe, resultType: "Engagement" };
          const vv = videoViews();
          if (vv > 0) return { results: vv, resultType: "Video Views" };
          const lk = pageLikes();
          if (lk > 0) return { results: lk, resultType: "Page Likes" };
          return { results: 0, resultType: "Engagement" };
        }
        if (obj === "OUTCOME_TRAFFIC" || obj === "LINK_CLICKS") {
          const lc = linkClicks();
          if (lc > 0) return { results: lc, resultType: "Link Clicks" };
          const m = messages();
          if (m > 0) return { results: m, resultType: "Messages" };
          return { results: 0, resultType: "Link Clicks" };
        }
        if (obj === "OUTCOME_AWARENESS" || obj === "REACH" || obj === "BRAND_AWARENESS") {
          return { results: reach, resultType: "Reach" };
        }
        if (obj === "OUTCOME_APP_PROMOTION" || obj === "APP_INSTALLS") {
          return { results: appInstalls(), resultType: "App Installs" };
        }

        // 3) Generic priority fallback when neither optimization_goal nor objective is known
        const p = purchases();
        if (p > 0) return { results: p, resultType: "Purchases" };
        const m = messages();
        if (m > 0) return { results: m, resultType: "Messages" };
        const l = leads();
        if (l > 0) return { results: l, resultType: "Leads" };
        const lc = linkClicks();
        if (lc > 0) return { results: lc, resultType: "Link Clicks" };
        const pe = postEng();
        if (pe > 0) return { results: pe, resultType: "Engagement" };
        const vv = videoViews();
        if (vv > 0) return { results: vv, resultType: "Video Views" };
        const lk = pageLikes();
        if (lk > 0) return { results: lk, resultType: "Page Likes" };
        return { results: 0, resultType: "" };
      };

      const computeMetaDurationDays = (startRaw: string, endRaw: string, startDate: string, endDate: string): number => {
        if (!startDate || !endDate || endDate < startDate) return 0;
        const sMs = startRaw ? Date.parse(startRaw) : NaN;
        const eMs = endRaw ? Date.parse(endRaw) : NaN;
        if (Number.isFinite(sMs) && Number.isFinite(eMs) && eMs > sMs) {
          return Math.max(1, Math.round((eMs - sMs) / 86400000));
        }
        const sUtc = Date.parse(`${startDate}T00:00:00Z`);
        const eUtc = Date.parse(`${endDate}T00:00:00Z`);
        if (Number.isFinite(sUtc) && Number.isFinite(eUtc) && eUtc >= sUtc) {
          return Math.max(1, Math.round((eUtc - sUtc) / 86400000));
        }
        return 0;
      };
      const campInfoById = new Map<string, { name: string; objective: string; appStatus: string; effectiveStatus: string; adRejected: boolean; disapprovedAds: number; rejectedReason: string; budgetUsd: number; startDate: string; createdDate: string; stopDate: string; durationDays: number }>();
      const nowMs = Date.now();
      const mapMetaCampStatus = (eff: string, rawStatus: string, campStopRaw: string, asSched?: AdsetSchedInfo, adH?: { activeAds: number; disapprovedAds: number; withIssuesAds: number; reasons: Set<string> }) => {
        const u = eff.toUpperCase();
        const r = rawStatus.toUpperCase();
        const disCnt = adH?.disapprovedAds || 0;
        const issCnt = adH?.withIssuesAds || 0;
        const actCnt = adH?.activeAds || 0;
        const campRej = u === "DISAPPROVED" || u === "WITH_ISSUES";
        const adsRej = (disCnt > 0 || issCnt > 0) && actCnt === 0;
        const rawReason = adH && adH.reasons.size ? [...adH.reasons].slice(0, 2).join(" · ") : "";
        if (u === "ARCHIVED" || u === "DELETED" || u === "COMPLETED" || r === "ARCHIVED" || r === "DELETED" || r === "COMPLETED") {
          return { appStatus: "completed", endedBySchedule: false, adRejected: false, disapprovedAds: disCnt, rejectedReason: "" };
        }
        const campStopMs = campStopRaw ? Date.parse(campStopRaw) : NaN;
        if (Number.isFinite(campStopMs) && campStopMs > 0 && campStopMs <= nowMs) {
          return { appStatus: "completed", endedBySchedule: true, adRejected: campRej || adsRej, disapprovedAds: disCnt, rejectedReason: rawReason };
        }
        if (!campStopRaw && asSched && asSched.count > 0 && !asSched.hasOpenEnded && asSched.latestEndMs > 0 && asSched.latestEndMs <= nowMs) {
          return { appStatus: "completed", endedBySchedule: true, adRejected: campRej || adsRej, disapprovedAds: disCnt, rejectedReason: rawReason };
        }
        if (u === "ACTIVE" && asSched && asSched.count > 0 && asSched.endedCount === asSched.count) {
          return { appStatus: "completed", endedBySchedule: true, adRejected: campRej || adsRej, disapprovedAds: disCnt, rejectedReason: rawReason };
        }
        if (campRej || adsRej) {
          return {
            appStatus: "paused",
            endedBySchedule: false,
            adRejected: true,
            disapprovedAds: Math.max(disCnt, campRej ? 1 : 0),
            rejectedReason: rawReason || (u === "DISAPPROVED" || disCnt > 0 ? "Ad Disapproved (Policy)" : "Ad With Issues"),
          };
        }
        if (u === "ACTIVE") return { appStatus: "running", endedBySchedule: false, adRejected: false, disapprovedAds: 0, rejectedReason: "" };
        return { appStatus: "paused", endedBySchedule: false, adRejected: false, disapprovedAds: 0, rejectedReason: "" };
      };
      if (campPaged && campPaged.ok) {
        campPaged.data.forEach((c) => {
          const cid = String(c.id || "").trim();
          if (!cid) return;
          const rawStatus = String(c.status || "").toUpperCase();
          const eff = String(c.effective_status || c.status || "ACTIVE").toUpperCase();
          const rawLife = Number(c.lifetime_budget || 0);
          const rawDaily = Number(c.daily_budget || 0);
          const budgetUsd = rawLife > 0 ? Number((rawLife / 100).toFixed(2)) : (rawDaily > 0 ? Number((rawDaily / 100).toFixed(2)) : 0);
          const asSched = adsetSchedByCampId.get(cid);
          const adH = adHealthByCampId.get(cid);
          const startRaw = c.start_time ? String(c.start_time).trim() : (asSched?.startRaw || (c.created_time ? String(c.created_time).trim() : ""));
          const startDate = formatMetaTimeToIsoDate(c.start_time) || asSched?.startDate || formatMetaTimeToIsoDate(c.created_time);
          const createdDate = formatMetaTimeToIsoDate(c.created_time);
          const campStopRaw = c.stop_time ? String(c.stop_time).trim() : "";
          const stopRaw = campStopRaw || asSched?.endRaw || "";
          const stopDate = formatMetaTimeToIsoDate(campStopRaw) || asSched?.endDate || "";
          const durationDays = computeMetaDurationDays(startRaw, stopRaw, startDate, stopDate);
          const mapped = mapMetaCampStatus(eff, rawStatus, campStopRaw, asSched, adH);
          campInfoById.set(cid, {
            name: String(c.name || "Meta Campaign"),
            objective: String(c.objective || "").toUpperCase(),
            appStatus: mapped.appStatus,
            effectiveStatus: mapped.endedBySchedule && eff === "ACTIVE" ? "COMPLETED" : eff,
            adRejected: mapped.adRejected,
            disapprovedAds: mapped.disapprovedAds,
            rejectedReason: mapped.rejectedReason,
            budgetUsd,
            startDate,
            createdDate,
            stopDate,
            durationDays,
          });
        });
      }

      const lifetimeSpendByCampId = new Map<string, number>();
      if (insLifeSettled.status === "fulfilled" && insLifeSettled.value.ok) {
        insLifeSettled.value.data.forEach((lr) => {
          const lcid = String(lr.campaign_id || "").trim();
          const lspend = Number(Number(lr.spend || 0).toFixed(2));
          if (lcid && Number.isFinite(lspend) && lspend > (lifetimeSpendByCampId.get(lcid) || 0)) {
            lifetimeSpendByCampId.set(lcid, lspend);
          }
        });
      }

      const seenCampIds = new Set<string>();
      const rows = insPaged.data.map((r) => {
        const cid = String(r.campaign_id || "");
        if (cid) seenCampIds.add(cid);
        const metaInfo = campInfoById.get(cid);
        const asSched = adsetSchedByCampId.get(cid);
        const objective = String(r.objective || metaInfo?.objective || "").toUpperCase();
        const optGoal = optGoalByCampId.get(cid) || "";
        const actions = Array.isArray(r.actions) ? r.actions as Array<{ action_type?: string; value?: string }> : [];
        const vals = Array.isArray(r.action_values) ? r.action_values as Array<{ action_type?: string; value?: string }> : [];
        const impressions = Number(r.impressions || 0);
        const reach = Number(r.reach || 0);
        const linkClicks = Number(r.inline_link_clicks || 0);
        const { results, resultType } = pickMetaResults(objective, optGoal, actions, linkClicks, reach, impressions);
        const revVal = pickActionVal(vals, ["omni_purchase", "offsite_conversion.fb_pixel_purchase", "purchase", "onsite_conversion.purchase"]);
        const spend = Number(Number(r.spend || 0).toFixed(2));
        const lifeSpendRaw = lifetimeSpendByCampId.get(cid);
        const lifetimeSpend = lifeSpendRaw !== undefined ? Number(Math.max(spend, lifeSpendRaw).toFixed(2)) : spend;
        const effStartDate = metaInfo?.startDate || asSched?.startDate || String(r.date_start || "").slice(0, 10);
        const effStopDate = metaInfo?.stopDate || asSched?.endDate || "";
        const effDurationDays = metaInfo?.durationDays || computeMetaDurationDays(asSched?.startRaw || "", asSched?.endRaw || "", effStartDate, effStopDate);
        const safeMetaStop = (effStopDate && effStopDate <= srvToday) ? effStopDate : "";
        const rawInsStop = String(r.date_stop || "").slice(0, 10);
        const safeInsStop = rawInsStop && rawInsStop <= srvToday ? rawInsStop : (rawInsStop ? srvToday : "");
        return {
          campaignId: cid,
          campaignName: String(r.campaign_name || metaInfo?.name || "Meta Campaign"),
          objective,
          resultType,
          spend,
          lifetimeSpend,
          impressions,
          reach,
          clicks: Number(r.clicks || 0),
          linkClicks,
          results,
          revenueUsd: Number(revVal.toFixed(2)),
          dateStart: String(r.date_start || effStartDate || ""),
          dateStop: safeInsStop || safeMetaStop || "",
          campStartDate: effStartDate || "",
          campCreatedDate: metaInfo?.createdDate || "",
          campaignEndDate: effStopDate || "",
          durationDays: effDurationDays,
          status: metaInfo?.appStatus || "running",
          metaEffectiveStatus: metaInfo?.effectiveStatus || "",
          adRejected: Boolean(metaInfo?.adRejected),
          disapprovedAds: metaInfo?.disapprovedAds || 0,
          rejectedReason: metaInfo?.rejectedReason || "",
          budgetUsd: metaInfo?.budgetUsd || 0,
          ...serializeAssets(cid),
        };
      });

      // Append $0-spend campaigns when active/review/rejected, or when tracked in works so final cumulative spend & completion status always sync
      const includeZeroNonActive = effectivePreset === "maximum" && !useCustomRange && !cutoffFrom && !cutoffTo && !activeOnly && !withSpendOnly;
      if (!withSpendOnly) {
        campInfoById.forEach((metaInfo, cid) => {
          if (seenCampIds.has(cid)) return;
          const isTracked = trackedCampSet.has(cid);
          const isFreshReview = ["IN_PROCESS", "PENDING_REVIEW", "PREAPPROVED"].includes(metaInfo.effectiveStatus);
          if (!includeZeroNonActive && !isTracked && metaInfo.appStatus !== "running" && !isFreshReview && !metaInfo.adRejected) return;
          if (!isTracked) {
            if (cutoffFrom && metaInfo.stopDate && metaInfo.stopDate < cutoffFrom) return;
            if (cutoffFrom && strictCutoff && metaInfo.startDate && metaInfo.startDate < cutoffFrom) return;
            if (cutoffTo && metaInfo.startDate && metaInfo.startDate > cutoffTo) return;
          }
          const safeMetaStop = (metaInfo.stopDate && metaInfo.stopDate <= srvToday) ? metaInfo.stopDate : srvToday;
          const trackedLifeSpend = Number((lifetimeSpendByCampId.get(cid) || 0).toFixed(2));
          rows.push({
            campaignId: cid,
            campaignName: metaInfo.name,
            objective: metaInfo.objective,
            resultType: "",
            spend: 0,
            lifetimeSpend: trackedLifeSpend,
            impressions: 0,
            reach: 0,
            clicks: 0,
            linkClicks: 0,
            results: 0,
            revenueUsd: 0,
            dateStart: metaInfo.startDate,
            dateStop: safeMetaStop,
            campStartDate: metaInfo.startDate,
            campCreatedDate: metaInfo.createdDate,
            campaignEndDate: metaInfo.stopDate || "",
            durationDays: metaInfo.durationDays || 0,
            status: metaInfo.appStatus,
            metaEffectiveStatus: metaInfo.effectiveStatus,
            adRejected: Boolean(metaInfo.adRejected),
            disapprovedAds: metaInfo.disapprovedAds || 0,
            rejectedReason: metaInfo.rejectedReason || "",
            budgetUsd: metaInfo.budgetUsd,
            ...serializeAssets(cid),
          });
        });
      }

      // Deduplicate strictly by campaignId in case Meta pagination repeats a record
      const uniqueRowsMap = new Map<string, typeof rows[number]>();
      rows.forEach((row) => {
        const key = String(row.campaignId || "").trim() || `${row.campaignName}__${row.dateStart}__${row.dateStop}`;
        const prev = uniqueRowsMap.get(key);
        if (!prev || row.spend > prev.spend) uniqueRowsMap.set(key, row);
      });
      let finalRows = [...uniqueRowsMap.values()];
      const beforeCutoffCount = finalRows.length;
      if (!useCustomRange && cutoffFrom) {
        finalRows = finalRows.filter((x) => {
          if (trackedCampSet.has(String(x.campaignId || "").trim())) return true;
          if (x.campaignEndDate && x.campaignEndDate < cutoffFrom) return false;
          if (strictCutoff) {
            const cmpStart = x.campStartDate || x.dateStart;
            if (cmpStart && cmpStart < cutoffFrom) return false;
          }
          return true;
        });
      }
      if (!useCustomRange && cutoffTo) {
        finalRows = finalRows.filter((x) => {
          if (trackedCampSet.has(String(x.campaignId || "").trim())) return true;
          const cmpStart = x.campStartDate || x.dateStart;
          if (cmpStart && cmpStart > cutoffTo) return false;
          return true;
        });
      }
      const cutoffSkipped = Math.max(0, beforeCutoffCount - finalRows.length);
      if (activeOnly) finalRows = finalRows.filter((x) => x.status === "running");
      if (withSpendOnly) finalRows = finalRows.filter((x) => x.spend > 0 || (includeLifetimeSpend && x.lifetimeSpend > 0));

      // Put running campaigns first, then highest spend first
      const stOrder: Record<string, number> = { running: 0, paused: 1, completed: 2 };
      finalRows.sort((a, b) => (stOrder[a.status] ?? 9) - (stOrder[b.status] ?? 9) || b.spend - a.spend);

      const totalSpend = Number(finalRows.reduce((s, x) => s + x.spend, 0).toFixed(2));
      const metaCounts = {
        totalCampaigns: finalRows.length,
        running: finalRows.filter((x) => x.status === "running").length,
        paused: finalRows.filter((x) => x.status === "paused").length,
        completed: finalRows.filter((x) => x.status === "completed").length,
        rejected: finalRows.filter((x) => x.adRejected).length,
        totalAds: adsPaged?.data?.length || 0,
        cutoffSkipped,
        campaignsWithPage: finalRows.filter((x) => x.pageIds.length > 0 || x.pageNames.length > 0).length,
        campaignsWithLink: finalRows.filter((x) => x.videoIds.length > 0 || x.postIds.length > 0 || x.creativeUrls.length > 0).length,
      };
      res.json({
        ok: true,
        adAccountId,
        datePreset: useCustomRange ? "custom" : effectivePreset,
        timeRange: useCustomRange ? { since: rawSince, until: rawUntil } : null,
        currency: accountSummary?.currency || "USD",
        totalSpend,
        totalCampaigns: finalRows.length,
        metaCounts,
        warnings: syncWarnings,
        accountSummary,
        rows: finalRows,
      });
    } catch (err: unknown) {
      res.status(502).json({ error: err instanceof Error ? err.message : tSrv(lang, "Meta API সংযোগ ব্যর্থ।", "Meta API connection failed.") });
    }
  });

  // Live Google Ads REST API v18 Insights Proxy (strictly pinned to googleads.googleapis.com)
  app.post("/api/google-ads/sync", async (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "অনুমতি নেই। আগে লগইন করুন।", "Unauthorized. Please log in first.") });
      return;
    }
    const activeCheck = verifyActiveServerAccount(claims, lang);
    if (!activeCheck.ok) {
      res.status(activeCheck.status).json(activeCheck);
      return;
    }
    const cleanCid = String(req.body?.customerId || "").replace(/\D/g, "");
    if (!/^\d{8,14}$/.test(cleanCid)) {
      res.status(400).json({ error: tSrv(lang, "সঠিক Google Ads Customer ID দিন (যেমন: 123-456-7890)।", "Enter a valid Google Ads Customer ID (e.g., 123-456-7890).") });
      return;
    }
    const accessToken = (typeof req.body?.accessToken === "string" && req.body.accessToken.trim()) || "";
    const devToken = (typeof req.body?.developerToken === "string" && req.body.developerToken.trim()) || String(process.env.GOOGLE_ADS_DEVELOPER_TOKEN || "").trim();
    if (!accessToken || !devToken) {
      res.status(400).json({
        error: tSrv(
          lang,
          "Google Ads OAuth Access Token ও Developer Token প্রয়োজন (অথবা নিচে Google Ads CSV / রিপোর্ট পেস্ট ইমপোর্ট ব্যবহার করুন)।",
          "Google Ads OAuth Access Token and Developer Token are required (or use Google Ads CSV paste import below)."
        ),
      });
      return;
    }
    const loginCid = String(req.body?.loginCustomerId || "").replace(/\D/g, "");
    const presetMap: Record<string, string> = {
      TODAY: "TODAY",
      YESTERDAY: "YESTERDAY",
      LAST_7_DAYS: "LAST_7_DAYS",
      LAST_30_DAYS: "LAST_30_DAYS",
      THIS_MONTH: "THIS_MONTH",
    };
    const rawPreset = String(req.body?.datePreset || "LAST_7_DAYS").toUpperCase();
    const gaqlPreset = presetMap[rawPreset] || "LAST_7_DAYS";
    const gaql = `SELECT campaign.id, campaign.name, campaign.status, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions, metrics.conversions_value, segments.date, customer.currency_code FROM campaign WHERE segments.date DURING ${gaqlPreset} AND metrics.cost_micros > 0 ORDER BY metrics.cost_micros DESC LIMIT 40`;

    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${accessToken}`,
        "developer-token": devToken,
      };
      if (/^\d{8,14}$/.test(loginCid)) {
        headers["login-customer-id"] = loginCid;
      }
      const gRes = await fetch(`https://googleads.googleapis.com/v18/customers/${cleanCid}/googleAds:searchStream`, {
        method: "POST",
        headers,
        body: JSON.stringify({ query: gaql }),
        signal: AbortSignal.timeout(12000),
      });
      const rawJson = await gRes.json().catch(() => ({})) as unknown;
      if (!gRes.ok) {
        const errObj = Array.isArray(rawJson) ? rawJson[0] : rawJson;
        const msg = (errObj as { error?: { message?: string } })?.error?.message || `Google Ads API HTTP ${gRes.status}`;
        res.status(gRes.status >= 400 ? gRes.status : 502).json({ error: msg });
        return;
      }
      const batches = Array.isArray(rawJson) ? rawJson : [rawJson];
      let accountCurrency = "USD";
      const byCamp = new Map<string, { campaignId: string; campaignName: string; spend: number; impressions: number; clicks: number; results: number; revenueUsd: number; dateStart: string; dateStop: string; status: string }>();
      batches.forEach((b) => {
        const results = (b as { results?: Array<Record<string, unknown>> })?.results;
        if (!Array.isArray(results)) return;
        results.forEach((row) => {
          const camp = (row.campaign || {}) as Record<string, unknown>;
          const met = (row.metrics || {}) as Record<string, unknown>;
          const seg = (row.segments || {}) as Record<string, unknown>;
          const cust = (row.customer || {}) as Record<string, unknown>;
          const curCode = String(cust.currencyCode || cust.currency_code || "").trim().toUpperCase();
          if (curCode) accountCurrency = curCode;
          const cid = String(camp.id || "");
          const name = String(camp.name || "Google Campaign");
          const dt = String(seg.date || new Date().toISOString().slice(0, 10));
          const key = cid || name;
          const prev = byCamp.get(key) || {
            campaignId: cid,
            campaignName: name,
            spend: 0,
            impressions: 0,
            clicks: 0,
            results: 0,
            revenueUsd: 0,
            dateStart: dt,
            dateStop: dt,
            status: String(camp.status || "ENABLED").toLowerCase() === "paused" ? "paused" : "running",
          };
          prev.spend += Number(met.costMicros ?? met.cost_micros ?? 0) / 1_000_000;
          prev.impressions += Number(met.impressions || 0);
          prev.clicks += Number(met.clicks || 0);
          prev.results += Number(met.conversions || 0);
          prev.revenueUsd += Number(met.conversionsValue ?? met.conversions_value ?? 0);
          if (dt && dt < prev.dateStart) prev.dateStart = dt;
          if (dt && dt > prev.dateStop) prev.dateStop = dt;
          byCamp.set(key, prev);
        });
      });
      const rows = Array.from(byCamp.values()).map((r) => ({
        ...r,
        spend: Number(r.spend.toFixed(2)),
        results: Number(r.results.toFixed(2)),
        revenueUsd: Number(r.revenueUsd.toFixed(2)),
      }));
      res.json({ ok: true, customerId: cleanCid, datePreset: gaqlPreset, currency: accountCurrency, rows });
    } catch (err: unknown) {
      res.status(502).json({ error: err instanceof Error ? err.message : tSrv(lang, "Google Ads API সংযোগ ব্যর্থ।", "Google Ads API connection failed.") });
    }
  });

  // SSRF-Protected Server-Side WhatsApp Gateway Relay
  app.post("/api/wa/send", async (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "অনুমতি নেই।", "Unauthorized.") });
      return;
    }
    const activeCheck = verifyActiveServerAccount(claims, lang);
    if (!activeCheck.ok) {
      res.status(activeCheck.status).json(activeCheck);
      return;
    }
    const targetUrl = isSafeExternalHttpsUrl(String(req.body?.apiUrl || ""));
    if (!targetUrl) {
      res.status(400).json({ error: tSrv(lang, "শুধুমাত্র নিরাপদ পাবলিক HTTPS WhatsApp Gateway URL অনুমোদিত।", "Only safe public HTTPS WhatsApp Gateway URLs are allowed.") });
      return;
    }
    const to = String(req.body?.to || "").replace(/[^\d+]/g, "").slice(0, 22);
    const body = String(req.body?.message || "").trim().slice(0, 2000);
    const token = String(req.body?.token || "").trim();
    if (!to || !body) {
      res.status(400).json({ error: tSrv(lang, "প্রাপকের নম্বর ও মেসেজ দিন।", "Enter recipient number and message.") });
      return;
    }
    try {
      const gwRes = await fetch(targetUrl.toString(), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ to, body, token }),
      });
      res.json({ ok: gwRes.ok, status: gwRes.status });
    } catch (err: unknown) {
      res.status(502).json({ error: err instanceof Error ? err.message : tSrv(lang, "WhatsApp Gateway ত্রুটি।", "WhatsApp Gateway error.") });
    }
  });

  // Server-Side Telegram Bot Alert & Daily Report Relay
  app.post("/api/telegram/send", async (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "অনুমতি নেই।", "Unauthorized.") });
      return;
    }
    const activeCheck = verifyActiveServerAccount(claims, lang);
    if (!activeCheck.ok) {
      res.status(activeCheck.status).json(activeCheck);
      return;
    }
    const botToken = String(req.body?.botToken || "").trim();
    const chatId = String(req.body?.chatId || "").trim();
    const text = String(req.body?.text || "").trim().slice(0, 3800);
    if (!/^\d{5,15}:[A-Za-z0-9_-]{20,100}$/.test(botToken)) {
      res.status(400).json({ error: tSrv(lang, "সঠিক Telegram Bot Token দিন।", "Invalid Telegram Bot Token format.") });
      return;
    }
    if (!/^-?\d{4,24}$|^@[A-Za-z0-9_]{4,40}$/.test(chatId)) {
      res.status(400).json({ error: tSrv(lang, "সঠিক Telegram Chat ID দিন।", "Invalid Telegram Chat ID format.") });
      return;
    }
    if (!text) {
      res.status(400).json({ error: tSrv(lang, "মেসেজ লিখুন।", "Message text is required.") });
      return;
    }
    const endpoint = `https://api.telegram.org/bot${botToken}/sendMessage`;
    try {
      let tgRes = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, text, parse_mode: "Markdown" }),
      });
      let data = (await tgRes.json().catch(() => ({}))) as { ok?: boolean; description?: string };
      if (!tgRes.ok || !data?.ok) {
        tgRes = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: chatId, text }),
        });
        data = (await tgRes.json().catch(() => ({}))) as { ok?: boolean; description?: string };
      }
      if (!tgRes.ok || !data?.ok) {
        res.status(400).json({ error: data?.description || tSrv(lang, "Telegram-এ মেসেজ পাঠানো যায়নি।", "Failed to deliver Telegram message.") });
        return;
      }
      res.json({ ok: true });
    } catch (err: unknown) {
      res.status(502).json({ error: err instanceof Error ? err.message : tSrv(lang, "Telegram সার্ভার ত্রুটি।", "Telegram relay error.") });
    }
  });

  function pushWebhookLog(req: http.IncomingMessage, entry: Omit<WebhookEventLog, "id" | "ts" | "time" | "sourceIp">) {
    if (!Array.isArray(workspaceStore.webhookLogs)) workspaceStore.webhookLogs = [];
    workspaceStore.webhookLogs.unshift({
      id: `whl_${Date.now().toString(36)}_${crypto.randomBytes(2).toString("hex")}`,
      ts: Date.now(),
      time: fmtSrvTime("en"),
      sourceIp: extractClientIp(req),
      ...entry,
    });
    workspaceStore.webhookLogs = workspaceStore.webhookLogs.slice(0, 100);
    persistWorkspaceStore();
  }

  function parseMobileBankingSms(rawSmsInput: string, senderHint = "") {
    const bnMap: Record<string, string> = { "০": "0", "১": "1", "২": "2", "৩": "3", "৪": "4", "৫": "5", "৬": "6", "৭": "7", "৮": "8", "৯": "9" };
    const normSms = String(rawSmsInput || "").replace(/[০-৯]/g, (d) => bnMap[d] || d).trim().slice(0, 700);
    const hintText = `${senderHint} ${normSms}`;
    let method = "";
    if (/nagad|নগদ/i.test(hintText)) method = "Nagad";
    else if (/rocket|dbbl|dutch[-\s]?bangla|রকেট|ডাচ[-\s]?বাংলা/i.test(hintText)) method = "Rocket";
    else if (/upay|উপায়|উপায়/i.test(hintText)) method = "Upay";
    else if (/b[-\s]?kash|বিকাশ/i.test(hintText)) method = "bKash";
    else if (/\b(?:bank|npsb|beftn|rtgs|eft|brac|city|ebl|islami|ibbl|sonali|pubali|ucb|prime|mtb|hsbc)\b|ব্যাংক/i.test(hintText)) method = "Bank";
    else if (/\btxnid\b/i.test(normSms) && /\b(?:money\s+received|cash\s+in|comm:|ref:|sender:)\b/i.test(normSms)) method = "Nagad";
    else if (/\ba\/c\s*:?\s*\*?\d*01[3-9]\d{9}\b/i.test(normSms)) method = "Rocket";
    else if (/\btrxid\b/i.test(normSms) && /\byou have received\b|\bcash in tk\b|\bbalance tk\b/i.test(normSms)) method = "bKash";

    const looksIncoming = /received|money\s+received|cash[-\s]?in|payment\s+received|send\s+money\s+received|credited|deposited|টাকা.*পেয়েছেন|ক্যাশ\s*ইন/i.test(normSms);
    let trxId = "";
    let amount = 0;
    let senderPhone = "";
    const txMatch = normSms.match(/(?:Trx\s*ID|Txn\s*ID|Transaction\s*ID|TrxId|TxnId|TxID)\s*[:#-]?\s*([A-Z0-9]{6,30})/i);
    if (txMatch?.[1]) trxId = txMatch[1].trim().slice(0, 60);

    const amtMatch = normSms.match(/(?:Amount\s*[:#-]?\s*)?(?:Tk|BDT|৳|টাকা)\.?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i)
      || normSms.match(/([0-9][0-9,]*(?:\.[0-9]{1,2})?)\s*(?:Tk|BDT|৳|টাকা)/i);
    if (amtMatch?.[1]) amount = Number(amtMatch[1].replace(/,/g, ""));

    const phMatch = normSms.match(/(?:from|Sender|প্রেরক)\s*[:#-]?\s*(\+?8801[3-9]\d{8}|01[3-9]\d{8})/i)
      || normSms.match(/(\+?8801[3-9]\d{8}|01[3-9]\d{8})/);
    if (phMatch?.[1]) senderPhone = phMatch[1].trim();

    return { normSms, looksIncoming, trxId, amount, method: method || "Other", senderPhone };
  }

  // Automated Payment Gateway Webhook (bKash / Nagad / SSLCommerz / SMS Forwarder)
  app.post("/api/webhooks/payment", (req, res) => {
    const expectedSecret = getActiveWebhookSecret();
    const provided = String(req.headers["x-webhook-secret"] || req.headers["x-api-key"] || "").trim();
    if (!provided || !timingSafeStrEqual(provided, expectedSecret)) {
      pushWebhookLog(req, { status: "rejected", httpStatus: 401, method: "-", trxId: "-", amount: 0, summary: "Invalid or missing webhook secret" });
      res.status(401).json({ error: "Invalid or missing x-webhook-secret header." });
      return;
    }
    const rawSms = String(
      req.body?.message ?? req.body?.text ?? req.body?.content ?? req.body?.msg ?? req.body?.body ?? req.body?.sms ?? ""
    ).trim().slice(0, 700);
    const smsSenderHint = String(req.body?.from || req.body?.sender || "").trim();
    const parsed = parseMobileBankingSms(rawSms, smsSenderHint);

    let trxId = String(req.body?.trxId || req.body?.transaction_id || "").trim().slice(0, 60);
    let amount = Number(req.body?.amount || 0);
    let method = String(req.body?.method || req.body?.gateway || req.body?.provider || "").trim().slice(0, 30);
    let senderPhone = String(req.body?.senderPhone || req.body?.phone || "").trim().slice(0, 30);

    if (rawSms && parsed.looksIncoming) {
      if (!trxId && parsed.trxId) trxId = parsed.trxId;
      if (!(amount > 0) && parsed.amount > 0) amount = parsed.amount;
      if (!senderPhone && parsed.senderPhone) senderPhone = parsed.senderPhone;
    }
    if (!method) method = parsed.method || "bKash";
    const customerName = String(req.body?.customerName || req.body?.name || "Gateway Client").trim().slice(0, 80);
    const note = String(req.body?.note || (rawSms ? rawSms.slice(0, 200) : "Automated Gateway Webhook")).trim().slice(0, 200);
    if (!trxId || !(amount > 0)) {
      pushWebhookLog(req, { status: "error", httpStatus: 400, method, trxId: trxId || "-", amount: Math.max(0, amount || 0), summary: "Missing trxId or positive amount" });
      res.status(400).json({ error: "trxId and positive amount are required." });
      return;
    }
    if (workspaceStore.webhookPayments.some((p) => p.trxId.toLowerCase() === trxId.toLowerCase())) {
      pushWebhookLog(req, { status: "duplicate", httpStatus: 200, method, trxId, amount, summary: "Duplicate TrxID ignored" });
      res.json({ ok: true, duplicate: true });
      return;
    }
    const item: WebhookPaymentItem = {
      id: `wh_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      trxId,
      amount,
      method,
      senderPhone,
      customerName,
      note,
      source: "verified_gateway",
      status: "verified",
      ts: Date.now(),
      time: fmtSrvTime("en"),
    };
    workspaceStore.webhookPayments.unshift(item);
    workspaceStore.webhookPayments = workspaceStore.webhookPayments.slice(0, 120);

    const autoMatch = tryAutoActivateFromVerifiedPayment(item, {
      username: typeof req.body?.username === "string" ? req.body.username : undefined,
      userId: typeof req.body?.userId === "string" ? req.body.userId : undefined,
      planKey: typeof req.body?.planKey === "string" ? req.body.planKey : undefined,
      subscriptionRequestId: typeof req.body?.subscriptionRequestId === "string" ? req.body.subscriptionRequestId : undefined,
    });
    pushWebhookLog(req, {
      status: "ok",
      httpStatus: 200,
      method,
      trxId,
      amount,
      summary: autoMatch.matched ? `Auto-activated plan for ${autoMatch.request?.username || customerName}` : `Verified payment stored (${customerName})`,
    });
    persistWorkspaceStore();
    void sendPushToTargets(
      { superAdmins: true, prefKey: "payment" },
      {
        title: "💰 ভেরিফাইড পেমেন্ট ওয়েবহুক",
        body: `${method} ৳${amount} — ${customerName} (${trxId})`,
        tag: `wh-${item.id}`,
      }
    );
    res.json({
      ok: true,
      payment: item,
      autoActivatedSubscription: autoMatch.matched,
      subscriptionRequest: autoMatch.request || null,
    });
  });

  app.get("/api/webhooks/payment", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    const callerAcc = claims && claims.id !== "legacy-super-admin" ? workspaceStore.accounts.find((a) => a.id === claims.id) : null;
    if (!claims || (claims.role !== "super_admin" && !(claims.role === "admin" && !callerAcc?.ownerAccountId))) {
      res.status(403).json({ error: tSrv(lang, "শুধু প্ল্যাটফর্ম অ্যাডমিন ওয়েবহুক পেমেন্ট দেখতে পারবেন।", "Only Platform Admin can view webhook payments.") });
      return;
    }
    res.json({ ok: true, payments: workspaceStore.webhookPayments });
  });

  app.post("/api/webhooks/payment/simulate", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: tSrv(lang, "শুধু সুপার অ্যাডমিন টেস্ট ওয়েবহুক চালাতে পারবেন।", "Only Super Admin can run test webhooks.") });
      return;
    }
    const method = String(req.body?.method || "bKash").slice(0, 25);
    const amount = Math.max(1, Number(req.body?.amount) || 5000);
    const customerName = String(req.body?.customerName || "Demo Client").slice(0, 80);
    const senderPhone = String(req.body?.senderPhone || "01700000000").slice(0, 30);
    const reqTrx = typeof req.body?.trxId === "string" ? req.body.trxId.trim().slice(0, 60) : "";
    const trxId = reqTrx || `${method.slice(0, 2).toUpperCase()}${Date.now().toString().slice(-6)}${Math.random().toString(36).slice(2, 5).toUpperCase()}`;
    const item: WebhookPaymentItem = {
      id: `wh_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      trxId,
      amount,
      method,
      senderPhone,
      customerName,
      note: `Auto-Verified ${method} Webhook`,
      source: "simulated_test",
      status: "verified",
      ts: Date.now(),
      time: fmtSrvTime("en"),
    };
    workspaceStore.webhookPayments.unshift(item);
    workspaceStore.webhookPayments = workspaceStore.webhookPayments.slice(0, 120);
    const autoMatch = tryAutoActivateFromVerifiedPayment(item, {
      username: typeof req.body?.username === "string" ? req.body.username : undefined,
      userId: typeof req.body?.userId === "string" ? req.body.userId : undefined,
      planKey: typeof req.body?.planKey === "string" ? req.body.planKey : undefined,
      subscriptionRequestId: typeof req.body?.subscriptionRequestId === "string" ? req.body.subscriptionRequestId : undefined,
    });
    persistWorkspaceStore();
    void sendPushToTargets(
      { superAdmins: true, prefKey: "payment" },
      {
        title: "💰 টেস্ট পেমেন্ট ওয়েবহুক",
        body: `${method} ৳${amount} — ${customerName} (${trxId})`,
        tag: `wh-sim-${item.id}`,
      }
    );
    res.json({ ok: true, payment: item, autoActivatedSubscription: autoMatch.matched, subscriptionRequest: autoMatch.request || null });
  });

  app.post("/api/webhooks/payment/claim", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    const callerAcc = claims && claims.id !== "legacy-super-admin" ? workspaceStore.accounts.find((a) => a.id === claims.id) : null;
    if (!claims || (claims.role !== "super_admin" && !(claims.role === "admin" && !callerAcc?.ownerAccountId))) {
      res.status(403).json({ error: tSrv(lang, "অনুমতি নেই।", "Unauthorized.") });
      return;
    }
    const id = String(req.body?.id || "");
    const item = workspaceStore.webhookPayments.find((p) => p.id === id);
    if (!item) {
      res.status(404).json({ error: tSrv(lang, "পেমেন্ট পাওয়া যায়নি।", "Payment not found.") });
      return;
    }
    if (item.status === "claimed") {
      res.status(409).json({ error: tSrv(lang, "এই TrxID ইতিমধ্যেই হিসাবে জমা করা হয়েছে।", "This TrxID has already been claimed.") });
      return;
    }
    item.status = "claimed";
    item.claimedAt = Date.now();
    item.claimedBy = claims.username;
    persistWorkspaceStore();
    res.json({ ok: true, payment: item });
  });

  // Super Admin 1-Click SMS Paste -> Parse -> Store Verified Webhook & Auto-Activate Matching Subscription
  app.post("/api/superadmin/sms-payment-verify", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: tSrv(lang, "শুধু সুপার অ্যাডমিন SMS পেমেন্ট অটো-ভেরিফাই করতে পারবেন।", "Only Super Admin can auto-verify SMS payments.") });
      return;
    }
    const rawSms = String(req.body?.rawSms || req.body?.message || "").trim().slice(0, 700);
    const parsed = parseMobileBankingSms(rawSms, String(req.body?.method || ""));
    const trxId = String(req.body?.trxId || parsed.trxId || "").trim().slice(0, 60);
    const amount = Number(req.body?.amount || parsed.amount || 0);
    const method = String(req.body?.method || parsed.method || "bKash").trim().slice(0, 30);
    const senderPhone = String(req.body?.senderPhone || parsed.senderPhone || "").trim().slice(0, 30);
    const customerName = String(req.body?.customerName || "SMS Verified Payment").trim().slice(0, 80);

    if (!trxId || !(amount > 0)) {
      res.status(400).json({ error: tSrv(lang, "SMS থেকে TrxID ও টাকার পরিমাণ পাওয়া যায়নি। আসল bKash/Nagad SMS পেস্ট করুন।", "Could not extract TrxID and positive amount from SMS.") });
      return;
    }
    let item = workspaceStore.webhookPayments.find((p) => p.trxId.toLowerCase() === trxId.toLowerCase());
    let duplicate = false;
    if (item) {
      duplicate = true;
    } else {
      item = {
        id: `wh_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
        trxId,
        amount,
        method,
        senderPhone,
        customerName,
        note: rawSms ? rawSms.slice(0, 200) : `Admin SMS Verified (${method})`,
        source: "verified_gateway",
        status: "verified",
        ts: Date.now(),
        time: fmtSrvTime("en"),
      };
      workspaceStore.webhookPayments.unshift(item);
      workspaceStore.webhookPayments = workspaceStore.webhookPayments.slice(0, 120);
    }

    const autoMatch = item.status === "verified"
      ? tryAutoActivateFromVerifiedPayment(item, {
          username: typeof req.body?.username === "string" ? req.body.username : undefined,
          userId: typeof req.body?.userId === "string" ? req.body.userId : undefined,
          planKey: typeof req.body?.planKey === "string" ? req.body.planKey : undefined,
          subscriptionRequestId: typeof req.body?.subscriptionRequestId === "string" ? req.body.subscriptionRequestId : undefined,
        })
      : { matched: false };

    pushWebhookLog(req, {
      status: duplicate ? "duplicate" : "ok",
      httpStatus: 200,
      method,
      trxId,
      amount,
      summary: autoMatch.matched
        ? `Admin SMS auto-activated ${autoMatch.request?.username || ""}`
        : `Admin SMS verified & stored (${trxId})`,
    });
    persistWorkspaceStore();
    res.json({
      ok: true,
      duplicate,
      parsed: { trxId, amount, method, senderPhone },
      payment: item,
      autoActivatedSubscription: autoMatch.matched,
      subscriptionRequest: autoMatch.request || null,
    });
  });

  app.get("/api/community", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "সেশন অনুমোদিত নয়।", "Session unauthorized.") });
      return;
    }
    const activeCheck = verifyActiveServerAccount(claims, lang);
    if (!activeCheck.ok) {
      res.status(activeCheck.status).json(activeCheck);
      return;
    }
    recordActiveHttpSession(req, claims);
    res.json({ ...communityStore, publicProfiles: buildPublicProfilesList() });
  });

  app.get("/api/public-profiles", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "সেশন অনুমোদিত নয়।", "Session unauthorized.") });
      return;
    }
    const activeCheck = verifyActiveServerAccount(claims, lang);
    if (!activeCheck.ok) {
      res.status(activeCheck.status).json(activeCheck);
      return;
    }
    res.json({ ok: true, publicProfiles: buildPublicProfilesList() });
  });

  // Tenant-Scoped Client Portal API (allows every agency owner to publish live Client Portals & collect orders/payments without external RTDB credentials)
  app.post("/api/portal/publish", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "সেশন অনুমোদিত নয়।", "Session unauthorized.") });
      return;
    }
    const activeCheck = verifyActiveServerAccount(claims, lang);
    if (!activeCheck.ok) {
      res.status(activeCheck.status).json(activeCheck);
      return;
    }
    const portalKey = String(req.body?.portalKey || "").trim();
    const payload = req.body?.payload;
    if (!/^[a-zA-Z0-9._-]{4,140}$/.test(portalKey)) {
      res.status(400).json({ error: tSrv(lang, "সঠিক পোর্টাল কী দিন।", "Invalid portal key.") });
      return;
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload) || !String((payload as Record<string, unknown>).customerName || "").trim()) {
      res.status(400).json({ error: tSrv(lang, "পোর্টাল ডেটা সঠিক নয়।", "Invalid portal payload.") });
      return;
    }
    const wKey = workspaceKeyForClaims(claims);
    if (!workspaceStore.portals || typeof workspaceStore.portals !== "object") workspaceStore.portals = {};
    const existing = workspaceStore.portals[portalKey];
    if (existing && existing.workspaceKey !== wKey) {
      res.status(403).json({ error: tSrv(lang, "এই পোর্টাল কী অন্য এজেন্সির অধীনে রয়েছে।", "Portal key belongs to another workspace.") });
      return;
    }
    workspaceStore.portals[portalKey] = {
      workspaceKey: wKey,
      ownerAccountId: claims.id,
      payload: payload as Record<string, unknown>,
      updatedAt: Date.now(),
    };
    persistWorkspaceStore();
    res.json({ ok: true, portalKey });
  });

  app.get("/api/portal-inbox", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "সেশন অনুমোদিত নয়।", "Session unauthorized.") });
      return;
    }
    const activeCheck = verifyActiveServerAccount(claims, lang);
    if (!activeCheck.ok) {
      res.status(activeCheck.status).json(activeCheck);
      return;
    }
    const wKey = workspaceKeyForClaims(claims);
    const orders = (Array.isArray(workspaceStore.portalOrders) ? workspaceStore.portalOrders : []).filter((o) => o.workspaceKey === wKey);
    const payments = (Array.isArray(workspaceStore.portalPayments) ? workspaceStore.portalPayments : []).filter((p) => p.workspaceKey === wKey);
    const messages = (Array.isArray(workspaceStore.portalMessages) ? workspaceStore.portalMessages : []).filter((m) => m.workspaceKey === wKey).slice(0, 200);
    const approvals = (Array.isArray(workspaceStore.portalApprovals) ? workspaceStore.portalApprovals : []).filter((a) => a.workspaceKey === wKey).slice(0, 200);
    res.json({ ok: true, orders, payments, messages, approvals });
  });

  app.post("/api/portal-inbox/order-status", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "সেশন অনুমোদিত নয়।", "Session unauthorized.") });
      return;
    }
    const activeCheck = verifyActiveServerAccount(claims, lang);
    if (!activeCheck.ok) {
      res.status(activeCheck.status).json(activeCheck);
      return;
    }
    const wKey = workspaceKeyForClaims(claims);
    const id = String(req.body?.id || "").trim();
    const rawStatus = String(req.body?.status || "pending").trim();
    const allowedStatuses = new Set(["pending", "running", "completed", "cancelled"]);
    if (!id || !allowedStatuses.has(rawStatus)) {
      res.status(400).json({ error: tSrv(lang, "সঠিক অর্ডার আইডি ও স্ট্যাটাস দিন।", "Valid order ID and status required.") });
      return;
    }
    const target = (workspaceStore.portalOrders || []).find((o) => o.id === id && o.workspaceKey === wKey);
    if (!target) {
      res.status(404).json({ error: tSrv(lang, "অর্ডার পাওয়া যায়নি।", "Order not found.") });
      return;
    }
    target.status = rawStatus as "pending" | "running" | "completed" | "cancelled";
    if (typeof req.body?.adminReply === "string") {
      target.adminReply = req.body.adminReply.trim().slice(0, 400);
    }
    target.statusUpdatedAt = Date.now();
    persistWorkspaceStore();
    res.json({ ok: true, order: target });
  });

  app.post("/api/portal-inbox/reply", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "সেশন অনুমোদিত নয়।", "Session unauthorized.") });
      return;
    }
    const activeCheck = verifyActiveServerAccount(claims, lang);
    if (!activeCheck.ok) {
      res.status(activeCheck.status).json(activeCheck);
      return;
    }
    const wKey = workspaceKeyForClaims(claims);
    const portalKey = String(req.body?.portalKey || "").trim();
    const text = String(req.body?.text || "").trim().slice(0, 600);
    if (!portalKey || !text) {
      res.status(400).json({ error: tSrv(lang, "পোর্টাল কী এবং মেসেজ দিন।", "Portal key and message required.") });
      return;
    }
    const rec = workspaceStore.portals?.[portalKey];
    if (!rec || rec.workspaceKey !== wKey) {
      res.status(404).json({ error: tSrv(lang, "ক্লায়েন্ট পোর্টাল পাওয়া যায়নি।", "Client portal not found.") });
      return;
    }
    const payload = rec.payload || {};
    const msg: PortalMessageItem = {
      id: `pm_${Date.now().toString(36)}_${crypto.randomBytes(2).toString("hex")}`,
      portalKey,
      workspaceKey: wKey,
      customerId: String(payload.customerId || "").slice(0, 80),
      customerName: String(payload.customerName || "Client").slice(0, 100),
      sender: "admin",
      senderName: String(activeCheck.acc?.name || payload.agencyName || "Agency").slice(0, 80),
      text,
      ts: Date.now(),
      time: fmtSrvTime("en"),
    };
    if (!Array.isArray(workspaceStore.portalMessages)) workspaceStore.portalMessages = [];
    workspaceStore.portalMessages.unshift(msg);
    workspaceStore.portalMessages = workspaceStore.portalMessages.slice(0, 1000);
    persistWorkspaceStore();
    res.json({ ok: true, message: msg });
  });

  app.post("/api/portal-inbox/approval-resolve", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "সেশন অনুমোদিত নয়।", "Session unauthorized.") });
      return;
    }
    const activeCheck = verifyActiveServerAccount(claims, lang);
    if (!activeCheck.ok) {
      res.status(activeCheck.status).json(activeCheck);
      return;
    }
    const wKey = workspaceKeyForClaims(claims);
    const id = String(req.body?.id || "").trim();
    const target = (workspaceStore.portalApprovals || []).find((a) => a.id === id && a.workspaceKey === wKey);
    if (!target) {
      res.status(404).json({ error: tSrv(lang, "অ্যাপ্রুভাল রেকর্ড পাওয়া যায়নি।", "Approval item not found.") });
      return;
    }
    target.resolved = req.body?.resolved !== false;
    persistWorkspaceStore();
    res.json({ ok: true, approval: target });
  });

  app.post("/api/portal-inbox/delete", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "সেশন অনুমোদিত নয়।", "Session unauthorized.") });
      return;
    }
    const activeCheck = verifyActiveServerAccount(claims, lang);
    if (!activeCheck.ok) {
      res.status(activeCheck.status).json(activeCheck);
      return;
    }
    const wKey = workspaceKeyForClaims(claims);
    const kind = String(req.body?.kind || "");
    const id = String(req.body?.id || "").trim();
    if (!id || (kind !== "order" && kind !== "payment" && kind !== "approval" && kind !== "message")) {
      res.status(400).json({ error: tSrv(lang, "সঠিক আইডি দিন।", "Invalid request item.") });
      return;
    }
    if (kind === "order" && Array.isArray(workspaceStore.portalOrders)) {
      workspaceStore.portalOrders = workspaceStore.portalOrders.filter((o) => !(o.id === id && o.workspaceKey === wKey));
    } else if (kind === "payment" && Array.isArray(workspaceStore.portalPayments)) {
      workspaceStore.portalPayments = workspaceStore.portalPayments.filter((p) => !(p.id === id && p.workspaceKey === wKey));
    } else if (kind === "approval" && Array.isArray(workspaceStore.portalApprovals)) {
      workspaceStore.portalApprovals = workspaceStore.portalApprovals.filter((a) => !(a.id === id && a.workspaceKey === wKey));
    } else if (kind === "message" && Array.isArray(workspaceStore.portalMessages)) {
      workspaceStore.portalMessages = workspaceStore.portalMessages.filter((m) => !(m.id === id && m.workspaceKey === wKey));
    }
    persistWorkspaceStore();
    res.json({ ok: true });
  });

  app.get("/api/portal/:portalKey", (req, res) => {
    const lang = reqLang(req);
    const portalKey = String(req.params.portalKey || "").trim();
    const rec = workspaceStore.portals?.[portalKey];
    if (!rec) {
      res.status(404).json({ error: tSrv(lang, "ক্লায়েন্ট পোর্টাল পাওয়া যায়নি।", "Client portal not found.") });
      return;
    }
    const orders = (Array.isArray(workspaceStore.portalOrders) ? workspaceStore.portalOrders : [])
      .filter((o) => o.portalKey === portalKey)
      .slice(0, 50)
      .map((o) => ({
        id: o.id,
        platform: o.platform,
        campName: o.campName,
        budget: o.budget,
        days: o.days,
        note: o.note,
        status: o.status || "pending",
        adminReply: o.adminReply || "",
        ts: o.ts,
        time: o.time,
      }));
    const messages = (Array.isArray(workspaceStore.portalMessages) ? workspaceStore.portalMessages : [])
      .filter((m) => m.portalKey === portalKey)
      .slice(0, 60);
    const approvals = (Array.isArray(workspaceStore.portalApprovals) ? workspaceStore.portalApprovals : [])
      .filter((a) => a.portalKey === portalKey)
      .slice(0, 100);
    res.json({ ok: true, portalKey, payload: rec.payload, orders, messages, approvals });
  });

  app.post("/api/portal/:portalKey/approve", (req, res) => {
    const lang = reqLang(req);
    const portalKey = String(req.params.portalKey || "").trim();
    const rec = workspaceStore.portals?.[portalKey];
    if (!rec) {
      res.status(404).json({ error: tSrv(lang, "ক্লায়েন্ট পোর্টাল পাওয়া যায়নি।", "Client portal not found.") });
      return;
    }
    const workKey = String(req.body?.workKey || "").trim().slice(0, 140);
    const campName = String(req.body?.campName || "").trim().slice(0, 140);
    const decision = req.body?.decision === "changes_requested" ? "changes_requested" : "approved";
    const feedback = String(req.body?.feedback || "").trim().slice(0, 500);
    if (!workKey || !campName) {
      res.status(400).json({ error: tSrv(lang, "ক্যাম্পেইন তথ্য সঠিক নয়।", "Campaign info is required.") });
      return;
    }
    const payload = rec.payload || {};
    if (!Array.isArray(workspaceStore.portalApprovals)) workspaceStore.portalApprovals = [];
    workspaceStore.portalApprovals = workspaceStore.portalApprovals.filter(
      (a) => !(a.portalKey === portalKey && a.workKey === workKey)
    );
    const item: PortalApprovalItem = {
      id: `pa_${Date.now().toString(36)}_${crypto.randomBytes(2).toString("hex")}`,
      portalKey,
      workspaceKey: rec.workspaceKey,
      customerId: String(payload.customerId || "").slice(0, 80),
      customerName: String(payload.customerName || "Client").slice(0, 100),
      workKey,
      campName,
      decision,
      feedback,
      resolved: decision === "approved",
      ts: Date.now(),
      time: fmtSrvTime("en"),
    };
    workspaceStore.portalApprovals.unshift(item);
    workspaceStore.portalApprovals = workspaceStore.portalApprovals.slice(0, 500);
    persistWorkspaceStore();
    void sendPushToTargets(
      { workspaceKeys: [rec.workspaceKey] },
      {
        title: decision === "approved" ? "✅ ক্লায়েন্ট অ্যাপ্রুভাল" : "✏️ ক্লায়েন্ট পরিবর্তনের অনুরোধ",
        body: `${item.customerName}: ${campName}${feedback ? ` — ${feedback.slice(0, 80)}` : ""}`,
        tag: `pa-${item.id}`,
      }
    );
    res.json({ ok: true, approval: item });
  });

  app.post("/api/portal/:portalKey/message", (req, res) => {
    const lang = reqLang(req);
    const portalKey = String(req.params.portalKey || "").trim();
    const rec = workspaceStore.portals?.[portalKey];
    if (!rec) {
      res.status(404).json({ error: tSrv(lang, "ক্লায়েন্ট পোর্টাল পাওয়া যায়নি।", "Client portal not found.") });
      return;
    }
    const text = String(req.body?.text || "").trim().slice(0, 600);
    if (!text) {
      res.status(400).json({ error: tSrv(lang, "মেসেজ লিখুন।", "Message is required.") });
      return;
    }
    const payload = rec.payload || {};
    const msg: PortalMessageItem = {
      id: `pm_${Date.now().toString(36)}_${crypto.randomBytes(2).toString("hex")}`,
      portalKey,
      workspaceKey: rec.workspaceKey,
      customerId: String(payload.customerId || "").slice(0, 80),
      customerName: String(payload.customerName || "Client").slice(0, 100),
      sender: "client",
      senderName: String(payload.customerName || "Client").slice(0, 80),
      text,
      ts: Date.now(),
      time: fmtSrvTime("en"),
    };
    if (!Array.isArray(workspaceStore.portalMessages)) workspaceStore.portalMessages = [];
    workspaceStore.portalMessages.unshift(msg);
    workspaceStore.portalMessages = workspaceStore.portalMessages.slice(0, 1000);
    persistWorkspaceStore();
    void sendPushToTargets(
      { workspaceKeys: [rec.workspaceKey] },
      {
        title: "💬 ক্লায়েন্ট পোর্টাল মেসেজ",
        body: `${msg.customerName}: ${text.slice(0, 120)}`,
        tag: `pm-${msg.id}`,
      }
    );
    res.json({ ok: true, message: msg });
  });

  app.post("/api/portal/:portalKey/order", (req, res) => {
    const lang = reqLang(req);
    const portalKey = String(req.params.portalKey || "").trim();
    const rec = workspaceStore.portals?.[portalKey];
    if (!rec) {
      res.status(404).json({ error: tSrv(lang, "ক্লায়েন্ট পোর্টাল পাওয়া যায়নি।", "Client portal not found.") });
      return;
    }
    const campName = String(req.body?.campName || "").trim().slice(0, 140);
    const budget = Math.max(0, Math.min(1000000, Number(req.body?.budget) || 0));
    const days = Math.max(1, Math.min(3650, Math.round(Number(req.body?.days) || 7)));
    const platform = String(req.body?.platform || "Meta").trim().slice(0, 30);
    const note = String(req.body?.note || "").trim().slice(0, 600);
    if (!campName) {
      res.status(400).json({ error: tSrv(lang, "ক্যাম্পেইনের নাম লিখুন।", "Campaign name is required.") });
      return;
    }
    const payload = rec.payload || {};
    const order: PortalOrderItem = {
      id: `po_${Date.now().toString(36)}_${crypto.randomBytes(2).toString("hex")}`,
      portalKey,
      workspaceKey: rec.workspaceKey,
      customerId: String(payload.customerId || req.body?.customerId || "").slice(0, 80),
      customerName: String(payload.customerName || req.body?.customerName || "Client").slice(0, 100),
      phone: String(payload.customerPhone || req.body?.phone || "").slice(0, 40),
      platform,
      campName,
      budget,
      days,
      note,
      status: "pending",
      adminReply: "",
      statusUpdatedAt: Date.now(),
      ts: Date.now(),
      time: fmtSrvTime("en"),
    };
    if (!Array.isArray(workspaceStore.portalOrders)) workspaceStore.portalOrders = [];
    workspaceStore.portalOrders.unshift(order);
    workspaceStore.portalOrders = workspaceStore.portalOrders.slice(0, 500);
    persistWorkspaceStore();
    void sendPushToTargets(
      { workspaceKeys: [rec.workspaceKey] },
      {
        title: "🛒 নতুন ক্লায়েন্ট পোর্টাল অর্ডার",
        body: `${order.customerName}: ${campName} ($${budget} · ${days}d)`,
        tag: `po-${order.id}`,
      }
    );
    res.json({ ok: true, order });
  });

  app.post("/api/portal/:portalKey/payment", (req, res) => {
    const lang = reqLang(req);
    const portalKey = String(req.params.portalKey || "").trim();
    const rec = workspaceStore.portals?.[portalKey];
    if (!rec) {
      res.status(404).json({ error: tSrv(lang, "ক্লায়েন্ট পোর্টাল পাওয়া যায়নি।", "Client portal not found.") });
      return;
    }
    const amount = Number(req.body?.amount) || 0;
    const method = String(req.body?.method || "bKash").trim().slice(0, 60);
    const trxId = String(req.body?.trxId || "").trim().slice(0, 80);
    const note = String(req.body?.note || "").trim().slice(0, 400);
    const rawShot = typeof req.body?.screenshotData === "string" ? req.body.screenshotData : "";
    const screenshotData = rawShot.startsWith("data:image/") && rawShot.length <= 750000 ? rawShot : "";
    if (!(amount > 0) || amount > 100000000 || !trxId) {
      res.status(400).json({ error: tSrv(lang, "সঠিক টাকার পরিমাণ ও TrxID দিন।", "Enter valid amount and TrxID.") });
      return;
    }
    const payload = rec.payload || {};
    const payment: PortalPaymentItem = {
      id: `pp_${Date.now().toString(36)}_${crypto.randomBytes(2).toString("hex")}`,
      portalKey,
      workspaceKey: rec.workspaceKey,
      customerId: String(payload.customerId || req.body?.customerId || "").slice(0, 80),
      customerName: String(payload.customerName || req.body?.customerName || "Client").slice(0, 100),
      phone: String(payload.customerPhone || req.body?.phone || "").slice(0, 40),
      amount,
      method,
      trxId,
      note,
      screenshotData,
      ts: Date.now(),
      time: fmtSrvTime("en"),
    };
    if (!Array.isArray(workspaceStore.portalPayments)) workspaceStore.portalPayments = [];
    workspaceStore.portalPayments.unshift(payment);
    workspaceStore.portalPayments = workspaceStore.portalPayments.slice(0, 500);
    persistWorkspaceStore();
    void sendPushToTargets(
      { workspaceKeys: [rec.workspaceKey], prefKey: "payment" },
      {
        title: "💳 পোর্টাল পেমেন্ট ক্লেইম",
        body: `${payment.customerName}: ৳${amount} (${method} · ${trxId})`,
        tag: `pp-${payment.id}`,
      }
    );
    res.json({ ok: true, payment });
  });

  // Shareable Customer Onboarding Intake Form (?intake=TOKEN) & Approval Queue (scoped per workspace)
  const intakeSubmitRateBuckets = new Map<string, number[]>();
  const isIntakeRateLimited = (ip: string): boolean => {
    const now = Date.now();
    const win = 10 * 60 * 1000;
    const prev = (intakeSubmitRateBuckets.get(ip) || []).filter((t) => now - t < win);
    if (prev.length >= 15) {
      intakeSubmitRateBuckets.set(ip, prev);
      return true;
    }
    prev.push(now);
    intakeSubmitRateBuckets.set(ip, prev);
    if (intakeSubmitRateBuckets.size > 1000) {
      const oldestKey = intakeSubmitRateBuckets.keys().next().value;
      if (oldestKey) intakeSubmitRateBuckets.delete(oldestKey);
    }
    return false;
  };
  const extractFbRefServer = (rawUrl: string, rawPageId: string): { pageId: string; username: string } => {
    const pidArg = String(rawPageId || "").trim();
    if (/^\d{6,22}$/.test(pidArg)) return { pageId: pidArg, username: "" };
    const s = String(rawUrl || "").trim();
    if (!s) return { pageId: "", username: "" };
    if (/^\d{6,22}$/.test(s)) return { pageId: s, username: "" };
    let parsed: URL;
    try {
      parsed = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    } catch {
      return { pageId: "", username: "" };
    }
    const host = parsed.hostname.toLowerCase();
    if (!(host === "facebook.com" || host === "www.facebook.com" || host === "m.facebook.com" || host === "web.facebook.com" || host === "fb.com" || host === "www.fb.com")) {
      return { pageId: "", username: "" };
    }
    const full = parsed.toString();
    if (/\/(?:share|posts|videos|reel|reels|watch|photo|photos)\//i.test(parsed.pathname)) {
      return { pageId: "", username: "" };
    }
    const qId = parsed.searchParams.get("id") || parsed.searchParams.get("page_id") || parsed.searchParams.get("asset_id") || "";
    if (/^\d{6,22}$/.test(qId)) return { pageId: qId, username: "" };
    const mPeople = parsed.pathname.match(/\/people\/[^/]+\/(\d{6,22})(?:\/|$)/i);
    if (mPeople && mPeople[1]) return { pageId: mPeople[1], username: "" };
    const mTrail = full.match(/(?:facebook\.com|fb\.com)\/(?:[^/?#]*-)?(\d{10,22})(?:[/?#]|$)/i);
    if (mTrail && mTrail[1]) return { pageId: mTrail[1], username: "" };
    const seg = parsed.pathname.split("/").filter(Boolean)[0] || "";
    if (seg && !["profile.php", "pages", "groups", "events", "marketplace", "gaming", "help", "settings", "login", "share"].includes(seg.toLowerCase()) && /^[a-zA-Z0-9._-]{3,80}$/.test(seg)) {
      return { pageId: "", username: seg };
    }
    return { pageId: "", username: "" };
  };
  const sanitizeHttpUrl = (raw: string): string => {
    const v = String(raw || "").trim().slice(0, 400);
    if (!v) return "";
    const withProto = /^https?:\/\//i.test(v) ? v : (v.includes(".") && !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(v) ? `https://${v}` : "");
    if (!withProto) return "";
    try {
      const u = new URL(withProto);
      if (u.protocol !== "http:" && u.protocol !== "https:") return "";
      return u.toString();
    } catch {
      return "";
    }
  };
  const getOrCreateIntakeLink = (wKey: string, agencyName = "", agencyLogo = "") => {
    if (!workspaceStore.clientIntakeLinks || typeof workspaceStore.clientIntakeLinks !== "object") {
      workspaceStore.clientIntakeLinks = {};
    }
    let rec = workspaceStore.clientIntakeLinks[wKey];
    const cleanName = String(agencyName || "").trim().slice(0, 120);
    const cleanLogo = sanitizeHttpUrl(agencyLogo) || (String(agencyLogo || "").startsWith("data:image/") && String(agencyLogo).length <= 300000 ? String(agencyLogo) : "");
    if (!rec || !rec.token) {
      rec = {
        token: crypto.randomBytes(12).toString("base64url"),
        workspaceKey: wKey,
        agencyName: cleanName,
        agencyLogo: cleanLogo,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      workspaceStore.clientIntakeLinks[wKey] = rec;
      persistWorkspaceStore();
    } else if ((cleanName && rec.agencyName !== cleanName) || (cleanLogo && rec.agencyLogo !== cleanLogo)) {
      if (cleanName) rec.agencyName = cleanName;
      if (cleanLogo) rec.agencyLogo = cleanLogo;
      rec.updatedAt = Date.now();
      persistWorkspaceStore();
    }
    return rec;
  };
  const findIntakeLinkByToken = (token: string) => {
    const cleanTok = String(token || "").trim();
    if (!/^[a-zA-Z0-9_-]{10,64}$/.test(cleanTok)) return null;
    const links = workspaceStore.clientIntakeLinks || {};
    return Object.values(links).find((l) => l && l.token === cleanTok) || null;
  };

  const pageAvatarCache = new Map<string, { url: string; pageId: string; ts: number }>();
  const isAllowedFbHost = (hostRaw: string): boolean => {
    const h = hostRaw.toLowerCase();
    return h === "facebook.com" || h === "www.facebook.com" || h === "m.facebook.com" || h === "web.facebook.com" || h === "fb.com" || h === "www.fb.com";
  };
  const isAllowedFbImageUrl = (raw: string): boolean => {
    try {
      const u = new URL(raw);
      if (u.protocol !== "https:") return false;
      const h = u.hostname.toLowerCase();
      return h.endsWith(".fbcdn.net") || h.endsWith(".fbsbx.com") || h === "graph.facebook.com" || h.endsWith(".facebook.com");
    } catch {
      return false;
    }
  };
  const unwrapFbShareUrl = async (rawUrl: string): Promise<string> => {
    try {
      let cur = rawUrl;
      for (let hop = 0; hop < 3; hop++) {
        const parsed = new URL(/^https?:\/\//i.test(cur) ? cur : `https://${cur}`);
        if (!isAllowedFbHost(parsed.hostname)) return cur;
        if (!/\/share\//i.test(parsed.pathname)) return parsed.toString();
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), 3500);
        const r = await fetch(parsed.toString(), { method: "GET", redirect: "manual", headers: { "User-Agent": "Mozilla/5.0" }, signal: ac.signal }).finally(() => clearTimeout(timer));
        const loc = r.headers.get("location");
        if (!loc) return cur;
        const nextUrl = new URL(loc, parsed.toString());
        if (!isAllowedFbHost(nextUrl.hostname)) return cur;
        cur = nextUrl.toString();
      }
      return cur;
    } catch {
      return rawUrl;
    }
  };
  const resolvePageAvatarShared = async (rawUrl: string, rawPageId: string, metaToken: string) => {
    let workingUrl = rawUrl;
    if (/\/share\//i.test(workingUrl)) {
      workingUrl = await unwrapFbShareUrl(workingUrl);
    }
    const ref = extractFbRefServer(workingUrl, rawPageId);
    const hasTok = Boolean(metaToken);
    const baseKey = ref.pageId ? `id:${ref.pageId}` : (ref.username ? `un:${ref.username.toLowerCase()}` : "");
    if (!baseKey) return { ok: false, avatarUrl: "", pageId: "" };
    const cacheKey = `${hasTok ? "auth:" : "pub:"}${baseKey}`;
    const cached = pageAvatarCache.get(cacheKey);
    const ttl = cached?.url ? 30 * 60 * 1000 : 2 * 60 * 1000;
    if (cached && Date.now() - cached.ts < ttl) {
      return { ok: Boolean(cached.url), avatarUrl: cached.url, pageId: cached.pageId || ref.pageId };
    }
    let avatarUrl = "";
    let resolvedPageId = ref.pageId;
    const tryGraphPic = async (targetKey: string, tok: string) => {
      const gUrl = new URL(`https://graph.facebook.com/v21.0/${encodeURIComponent(targetKey)}/picture`);
      gUrl.searchParams.set("type", "normal");
      gUrl.searchParams.set("redirect", "false");
      if (tok) gUrl.searchParams.set("access_token", tok);
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 5000);
      const gRes = await fetch(gUrl.toString(), { method: "GET", signal: ac.signal }).finally(() => clearTimeout(timer));
      if (!gRes.ok) return "";
      const gJson = (await gRes.json().catch(() => null)) as { data?: { url?: string; is_silhouette?: boolean } } | null;
      const candUrl = String(gJson?.data?.url || "").trim();
      if (candUrl && !gJson?.data?.is_silhouette && isAllowedFbImageUrl(candUrl)) return candUrl;
      return "";
    };
    const tryGraphNode = async (targetKey: string, tok: string) => {
      if (!tok) return "";
      const mUrl = new URL(`https://graph.facebook.com/v21.0/${encodeURIComponent(targetKey)}`);
      mUrl.searchParams.set("fields", "id,picture.type(normal)");
      mUrl.searchParams.set("access_token", tok);
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 5000);
      const mRes = await fetch(mUrl.toString(), { method: "GET", signal: ac.signal }).finally(() => clearTimeout(timer));
      if (!mRes.ok) return "";
      const mJson = (await mRes.json().catch(() => null)) as { id?: string; picture?: { data?: { url?: string; is_silhouette?: boolean } } } | null;
      if (mJson?.id && /^\d{6,22}$/.test(String(mJson.id))) resolvedPageId = String(mJson.id);
      const candUrl = String(mJson?.picture?.data?.url || "").trim();
      if (candUrl && !mJson?.picture?.data?.is_silhouette && isAllowedFbImageUrl(candUrl)) return candUrl;
      return "";
    };
    try {
      const targetKey = ref.pageId || ref.username;
      if (metaToken) {
        avatarUrl = await tryGraphNode(targetKey, metaToken);
        if (!avatarUrl) avatarUrl = await tryGraphPic(targetKey, metaToken);
      }
      if (!avatarUrl) avatarUrl = await tryGraphPic(targetKey, "");
      if (!avatarUrl && resolvedPageId && resolvedPageId !== targetKey) {
        avatarUrl = await tryGraphPic(resolvedPageId, metaToken || "");
      }
      // Also check og:image from public facebook page strictly when host is facebook.com
      if (!avatarUrl && workingUrl && /^https?:\/\//i.test(workingUrl)) {
        try {
          const parsed = new URL(workingUrl);
          if (isAllowedFbHost(parsed.hostname)) {
            const ac = new AbortController();
            const timer = setTimeout(() => ac.abort(), 4500);
            const pRes = await fetch(parsed.toString(), {
              method: "GET",
              redirect: "follow",
              headers: { "User-Agent": "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)" },
              signal: ac.signal,
            }).finally(() => clearTimeout(timer));
            if (pRes.ok && isAllowedFbHost(new URL(pRes.url || parsed.toString()).hostname)) {
              const html = (await pRes.text()).slice(0, 120000);
              const ogMatch = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i)
                || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i);
              if (ogMatch && ogMatch[1]) {
                const rawOg = ogMatch[1].replace(/&amp;/g, "&").trim();
                if (isAllowedFbImageUrl(rawOg) && !/static\.xx\.fbcdn\.net\/rsrc\.php/i.test(rawOg)) {
                  avatarUrl = rawOg;
                }
              }
              if (!resolvedPageId) {
                const idMatch = html.match(/fb:\/\/(?:page|profile)\/(\d{6,22})/i);
                if (idMatch && idMatch[1]) resolvedPageId = idMatch[1];
              }
            }
          }
        } catch {
          // ignore og scrape failure
        }
      }
    } catch {
      // ignore remote lookup error and fall back gracefully
    }
    if (pageAvatarCache.size > 400) {
      const oldest = pageAvatarCache.keys().next().value;
      if (oldest) pageAvatarCache.delete(oldest);
    }
    pageAvatarCache.set(cacheKey, { url: avatarUrl, pageId: resolvedPageId, ts: Date.now() });
    return { ok: Boolean(avatarUrl), avatarUrl, pageId: resolvedPageId };
  };
  app.get("/api/page-avatar", async (req, res) => {
    const rawUrl = String(req.query.url || "").trim().slice(0, 400);
    const rawPageId = String(req.query.pageId || "").trim().slice(0, 40);
    const claims = extractBearer(req);
    const metaToken = claims ? String(process.env.META_ACCESS_TOKEN || "").trim() : "";
    const out = await resolvePageAvatarShared(rawUrl, rawPageId, metaToken);
    res.json(out);
  });
  app.post("/api/page-avatar", async (req, res) => {
    const claims = extractBearer(req);
    const rawUrl = String(req.body?.url || "").trim().slice(0, 400);
    const rawPageId = String(req.body?.pageId || "").trim().slice(0, 40);
    const suppliedTok = claims && typeof req.body?.metaToken === "string" ? req.body.metaToken.trim() : "";
    const metaToken = suppliedTok || (claims ? String(process.env.META_ACCESS_TOKEN || "").trim() : "");
    const out = await resolvePageAvatarShared(rawUrl, rawPageId, metaToken);
    res.json(out);
  });

  // Lightweight Meta campaign ad thumbnail refresher (heals expired fbcdn signed URLs on demand)
  const adThumbCache = new Map<string, { url: string; ts: number }>();
  const isSafeAdThumbUrl = (u: string) => {
    try {
      const p = new URL(u);
      return p.protocol === "https:" && !p.username && !p.password;
    } catch { return false; }
  };
  const isTinyThumbSrv = (u: string) => /[/_](?:p|s)64x64(?:[/_?.]|$)|safe_image\.php\?[^#]*&w=64\b/i.test(u);
  app.post("/api/meta/ad-thumb", async (req, res) => {
    const claims = extractBearer(req);
    if (!claims) { res.status(401).json({ ok: false, thumbnailUrl: "" }); return; }
    const campaignId = String(req.body?.campaignId || "").trim();
    if (!/^\d{5,30}$/.test(campaignId)) { res.json({ ok: false, thumbnailUrl: "" }); return; }
    const suppliedTok = typeof req.body?.metaToken === "string" ? req.body.metaToken.trim() : "";
    const token = suppliedTok || String(process.env.META_ACCESS_TOKEN || "").trim();
    if (!token) { res.json({ ok: false, thumbnailUrl: "" }); return; }

    const cacheHit = adThumbCache.get(campaignId);
    const ttl = cacheHit?.url ? 15 * 60_000 : 2 * 60_000;
    if (cacheHit && Date.now() - cacheHit.ts < ttl) {
      res.json({ ok: Boolean(cacheHit.url), thumbnailUrl: cacheHit.url });
      return;
    }
    let best = "";
    const consider = (raw: unknown) => {
      const u = String(raw || "").trim();
      if (!u || !isSafeAdThumbUrl(u)) return;
      if (!best || (isTinyThumbSrv(best) && !isTinyThumbSrv(u))) best = u;
    };
    try {
      const adsU = new URL(`https://graph.facebook.com/v21.0/${encodeURIComponent(campaignId)}/ads`);
      adsU.searchParams.set("fields", "creative{id,image_url,thumbnail_url,effective_object_story_id,object_story_id,video_id,object_story_spec,asset_feed_spec}");
      adsU.searchParams.set("limit", "5");
      adsU.searchParams.set("access_token", token);
      const r = await fetch(adsU.toString(), { method: "GET" });
      const data = r.ok ? (await r.json().catch(() => null) as { data?: Array<Record<string, unknown>> } | null) : null;
      let storyId = "";
      let videoId = "";
      let creativeId = "";
      for (const ad of data?.data || []) {
        const cr = (ad.creative && typeof ad.creative === "object") ? (ad.creative as Record<string, unknown>) : null;
        if (!cr) continue;
        if (!creativeId && /^\d{5,30}$/.test(String(cr.id || ""))) creativeId = String(cr.id);
        const sId = String(cr.effective_object_story_id || cr.object_story_id || "").trim();
        if (!storyId && sId.includes("_")) storyId = sId;
        if (!videoId && /^\d{5,30}$/.test(String(cr.video_id || ""))) videoId = String(cr.video_id);
        consider(cr.image_url);
        consider(cr.thumbnail_url);
        const spec = (cr.object_story_spec && typeof cr.object_story_spec === "object") ? (cr.object_story_spec as Record<string, unknown>) : null;
        if (spec) {
          const vData = (spec.video_data && typeof spec.video_data === "object") ? (spec.video_data as Record<string, unknown>) : null;
          if (!videoId && /^\d{5,30}$/.test(String(vData?.video_id || ""))) videoId = String(vData?.video_id);
          consider(vData?.image_url);
          const lData = (spec.link_data && typeof spec.link_data === "object") ? (spec.link_data as Record<string, unknown>) : null;
          consider(lData?.picture);
          const phData = (spec.photo_data && typeof spec.photo_data === "object") ? (spec.photo_data as Record<string, unknown>) : null;
          consider(phData?.url);
          const tData = (spec.template_data && typeof spec.template_data === "object") ? (spec.template_data as Record<string, unknown>) : null;
          consider(tData?.picture);
        }
        const feed = (cr.asset_feed_spec && typeof cr.asset_feed_spec === "object") ? (cr.asset_feed_spec as Record<string, unknown>) : null;
        if (feed && Array.isArray(feed.images)) {
          for (const im of feed.images) {
            if (im && typeof im === "object") consider((im as Record<string, unknown>).url);
          }
        }
        if (best && !isTinyThumbSrv(best)) break;
      }
      if ((!best || isTinyThumbSrv(best)) && storyId) {
        const pU = new URL(`https://graph.facebook.com/v21.0/${encodeURIComponent(storyId)}`);
        pU.searchParams.set("fields", "full_picture,picture");
        pU.searchParams.set("access_token", token);
        const pr = await fetch(pU.toString(), { method: "GET" }).catch(() => null);
        if (pr?.ok) {
          const pd = await pr.json().catch(() => null) as Record<string, unknown> | null;
          if (pd && !pd.error) { consider(pd.full_picture); consider(pd.picture); }
        }
      }
      if ((!best || isTinyThumbSrv(best)) && videoId) {
        const vU = new URL(`https://graph.facebook.com/v21.0/${encodeURIComponent(videoId)}`);
        vU.searchParams.set("fields", "picture");
        vU.searchParams.set("access_token", token);
        const vr = await fetch(vU.toString(), { method: "GET" }).catch(() => null);
        if (vr?.ok) {
          const vd = await vr.json().catch(() => null) as Record<string, unknown> | null;
          if (vd && !vd.error) consider(vd.picture);
        }
      }
      if ((!best || isTinyThumbSrv(best)) && creativeId) {
        const cU = new URL(`https://graph.facebook.com/v21.0/${encodeURIComponent(creativeId)}`);
        cU.searchParams.set("fields", "image_url,thumbnail_url");
        cU.searchParams.set("thumbnail_width", "256");
        cU.searchParams.set("thumbnail_height", "256");
        cU.searchParams.set("access_token", token);
        const cr = await fetch(cU.toString(), { method: "GET" }).catch(() => null);
        if (cr?.ok) {
          const cd = await cr.json().catch(() => null) as Record<string, unknown> | null;
          if (cd && !cd.error) { consider(cd.image_url); consider(cd.thumbnail_url); }
        }
      }
    } catch { /* ignore transient graph error */ }
    if (adThumbCache.size >= 2000) {
      const oldest = adThumbCache.keys().next().value;
      if (oldest) adThumbCache.delete(oldest);
    }
    adThumbCache.set(campaignId, { url: best, ts: Date.now() });
    res.json({ ok: Boolean(best), thumbnailUrl: best });
  });

  app.post("/api/client-intake/link", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "সেশন অনুমোদিত নয়।", "Session unauthorized.") });
      return;
    }
    const activeCheck = verifyActiveServerAccount(claims, lang);
    if (!activeCheck.ok) {
      res.status(activeCheck.status).json(activeCheck);
      return;
    }
    const wKey = workspaceKeyForClaims(claims);
    const rec = getOrCreateIntakeLink(wKey, String(req.body?.agencyName || ""), String(req.body?.agencyLogo || ""));
    res.json({ ok: true, token: rec.token, agencyName: rec.agencyName || "" });
  });

  app.post("/api/client-intake/link/rotate", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "সেশন অনুমোদিত নয়।", "Session unauthorized.") });
      return;
    }
    const activeCheck = verifyActiveServerAccount(claims, lang);
    if (!activeCheck.ok) {
      res.status(activeCheck.status).json(activeCheck);
      return;
    }
    const wKey = workspaceKeyForClaims(claims);
    if (!workspaceStore.clientIntakeLinks || typeof workspaceStore.clientIntakeLinks !== "object") {
      workspaceStore.clientIntakeLinks = {};
    }
    const prev = workspaceStore.clientIntakeLinks[wKey];
    const rec = {
      token: crypto.randomBytes(12).toString("base64url"),
      workspaceKey: wKey,
      agencyName: prev?.agencyName || String(req.body?.agencyName || "").slice(0, 120),
      agencyLogo: prev?.agencyLogo || "",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    workspaceStore.clientIntakeLinks[wKey] = rec;
    persistWorkspaceStore();
    res.json({ ok: true, token: rec.token });
  });

  app.get("/api/client-intake/list", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "সেশন অনুমোদিত নয়।", "Session unauthorized.") });
      return;
    }
    const activeCheck = verifyActiveServerAccount(claims, lang);
    if (!activeCheck.ok) {
      res.status(activeCheck.status).json(activeCheck);
      return;
    }
    const wKey = workspaceKeyForClaims(claims);
    const items = (Array.isArray(workspaceStore.clientIntakes) ? workspaceStore.clientIntakes : [])
      .filter((i) => i.workspaceKey === wKey && i.status === "pending")
      .sort((a, b) => Number(b.ts || 0) - Number(a.ts || 0))
      .slice(0, 200);
    const linkRec = workspaceStore.clientIntakeLinks?.[wKey] || null;
    res.json({ ok: true, items, token: linkRec?.token || "" });
  });

  app.post("/api/client-intake/:id/resolve", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "সেশন অনুমোদিত নয়।", "Session unauthorized.") });
      return;
    }
    const activeCheck = verifyActiveServerAccount(claims, lang);
    if (!activeCheck.ok) {
      res.status(activeCheck.status).json(activeCheck);
      return;
    }
    const id = String(req.params.id || "").trim();
    const action = String(req.body?.action || "").trim().toLowerCase();
    if (action !== "approve" && action !== "cancel") {
      res.status(400).json({ error: tSrv(lang, "সঠিক অ্যাকশন দিন।", "Invalid action.") });
      return;
    }
    const wKey = workspaceKeyForClaims(claims);
    const list = Array.isArray(workspaceStore.clientIntakes) ? workspaceStore.clientIntakes : [];
    const target = list.find((i) => i.id === id && i.workspaceKey === wKey);
    if (!target) {
      res.status(404).json({ error: tSrv(lang, "আবেদনটি পাওয়া যায়নি।", "Application not found.") });
      return;
    }
    target.status = action === "approve" ? "approved" : "cancelled";
    target.resolvedAt = Date.now();
    workspaceStore.clientIntakes = list.filter((i) => i.status === "pending" || Date.now() - Number(i.resolvedAt || i.ts) < 7 * 86400000).slice(0, 500);
    persistWorkspaceStore();
    res.json({ ok: true, item: target });
  });

  app.get("/api/client-intake/:token/info", (req, res) => {
    const lang = reqLang(req);
    const link = findIntakeLinkByToken(String(req.params.token || ""));
    if (!link) {
      res.status(404).json({ error: tSrv(lang, "ফর্ম লিংকটি সঠিক নয় বা মেয়াদ শেষ।", "This intake form link is invalid or expired.") });
      return;
    }
    res.json({
      ok: true,
      agencyName: link.agencyName || "Ads হিসাব ম্যানেজার",
      agencyLogo: link.agencyLogo || "",
    });
  });

  app.post("/api/client-intake/:token/submit", (req, res) => {
    const lang = reqLang(req);
    const ip = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "unknown").split(",")[0].trim();
    if (isIntakeRateLimited(ip)) {
      res.status(429).json({ error: tSrv(lang, "অনেকবার চেষ্টা হয়েছে। কিছুক্ষণ পর আবার চেষ্টা করুন।", "Too many submissions. Please try again later.") });
      return;
    }
    const link = findIntakeLinkByToken(String(req.params.token || ""));
    if (!link) {
      res.status(404).json({ error: tSrv(lang, "ফর্ম লিংকটি সঠিক নয় বা মেয়াদ শেষ।", "This intake form link is invalid or expired.") });
      return;
    }
    const name = String(req.body?.name || "").trim().slice(0, 100);
    const phoneRaw = String(req.body?.phone || "").trim().slice(0, 32);
    const phoneDigits = phoneRaw.replace(/\D/g, "");
    if (name.length < 2) {
      res.status(400).json({ error: tSrv(lang, "সঠিক নাম লিখুন।", "Please enter your name.") });
      return;
    }
    if (phoneDigits.length < 8 || phoneDigits.length > 15) {
      res.status(400).json({ error: tSrv(lang, "সঠিক ফোন নম্বর দিন।", "Please enter a valid phone number.") });
      return;
    }
    const pageName = String(req.body?.pageName || "").trim().slice(0, 120);
    const pageLink = sanitizeHttpUrl(String(req.body?.pageLink || ""));
    const rawEmail = String(req.body?.email || "").trim().slice(0, 120);
    const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail) ? rawEmail : "";
    const budget = String(req.body?.budget || "").trim().slice(0, 60);
    const note = String(req.body?.note || "").trim().slice(0, 500);
    const fbRef = extractFbRefServer(pageLink, "");
    if (!Array.isArray(workspaceStore.clientIntakes)) workspaceStore.clientIntakes = [];
    const pendingForWs = workspaceStore.clientIntakes.filter((i) => i.workspaceKey === link.workspaceKey && i.status === "pending");
    if (pendingForWs.length >= 200) {
      res.status(429).json({ error: tSrv(lang, "বর্তমানে অনেক আবেদন জমা আছে। সরাসরি ফোনে যোগাযোগ করুন।", "The queue is currently full. Please contact directly.") });
      return;
    }
    const item: ClientIntakeItem = {
      id: `ci_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`,
      workspaceKey: link.workspaceKey,
      token: link.token,
      name,
      phone: phoneRaw,
      pageName,
      pageLink,
      metaPageId: fbRef.pageId,
      email,
      budget,
      note,
      status: "pending",
      ts: Date.now(),
      time: fmtSrvTime("en"),
    };
    workspaceStore.clientIntakes.unshift(item);
    workspaceStore.clientIntakes = workspaceStore.clientIntakes.slice(0, 500);
    persistWorkspaceStore();
    void sendPushToTargets(
      { workspaceKeys: [link.workspaceKey] },
      {
        title: "📝 নতুন কাস্টমার আবেদন!",
        body: `${name} (${phoneRaw})${pageName ? ` · ${pageName}` : ""}`,
        tag: `ci-${item.id}`,
      }
    );
    res.json({ ok: true, id: item.id });
  });

  // Fast standalone HTML for ?intake=TOKEN — zero login flash, zero heavy app.js download
  const escHtmlSrv = (v: unknown) =>
    String(v ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch] || ch));
  app.use((req, res, next) => {
    if (req.method !== "GET" || (req.path !== "/" && req.path !== "/index.html")) { next(); return; }
    const rawTok = typeof req.query.intake === "string" ? req.query.intake.trim() : "";
    if (!rawTok) { next(); return; }
    const link = findIntakeLinkByToken(rawTok);
    const agencyName = link?.agencyName || "Ads হিসাব ম্যানেজার";
    const rawLogo = String(link?.agencyLogo || "");
    const safeLogo = (rawLogo.startsWith("https://") || rawLogo.startsWith("http://") || (rawLogo.startsWith("data:image/") && rawLogo.length <= 300000)) ? rawLogo : "";
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    const initLang = String(req.query.lang || "").trim().toLowerCase() === "en" ? "en" : "bn";
    const isEn = initLang === "en";
    if (!link) {
      res.status(404).send(`<!doctype html><html lang="${initLang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${isEn ? "Form Not Found" : "ফর্ম পাওয়া যায়নি"}</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font-family:"Hind Siliguri","Noto Sans Bengali",system-ui,sans-serif;background:#f4f6fb;color:#0f172a;padding:18px}.card{max-width:420px;width:100%;background:#fff;border:1px solid #e2e8f0;border-radius:18px;padding:28px 22px;text-align:center;box-shadow:0 16px 36px rgba(15,23,42,.08)}</style></head><body><div class="card"><div style="font-size:40px;margin-bottom:8px">⚠️</div><h2 style="margin:0 0 8px">${isEn ? "Form Not Found" : "ফর্মটি পাওয়া যায়নি"}</h2><p style="margin:0;color:#64748b;font-size:14px">${isEn ? "This link is invalid or has expired." : "এই লিংকটি সঠিক নয় অথবা মেয়াদ শেষ হয়ে গেছে।"}</p></div></body></html>`);
      return;
    }
    res.send(`<!doctype html>
<html lang="${initLang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#3157e8">
<title>${escHtmlSrv(agencyName)} — ${isEn ? "Client Intake Form" : "কাস্টমার ফর্ম"}</title>
<meta property="og:title" content="${escHtmlSrv(agencyName)} — ${isEn ? "New Client Form" : "নতুন কাস্টমার ফর্ম"}">
<meta property="og:description" content="${isEn ? "Fill out your details to get started with us." : "কাজ শুরু করতে আপনার তথ্য দিয়ে ফর্মটি পূরণ করুন।"}">
<style>
  *{box-sizing:border-box}
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:linear-gradient(160deg,#eef2ff 0%,#f8fafc 55%,#f0fdf4 100%);color:#0f172a;font-family:"Hind Siliguri","Noto Sans Bengali",system-ui,-apple-system,sans-serif;padding:18px}
  .wrap{position:relative;width:min(520px,100%);background:#fff;border:1px solid #e2e8f0;border-radius:20px;padding:26px 22px;box-shadow:0 20px 45px rgba(15,23,42,.1)}
  .lang-sw{position:absolute;top:14px;right:14px;display:inline-flex;border:1px solid #cbd5e1;border-radius:9px;overflow:hidden;background:#f8fafc}
  .lang-sw button{width:auto;margin:0;padding:5px 10px;border:0;border-radius:0;background:transparent;color:#475569;font:inherit;font-size:12px;font-weight:700;cursor:pointer;box-shadow:none}
  .lang-sw button.on{background:#3157e8;color:#fff}
  .hd{text-align:center;margin-bottom:20px;padding-top:10px}
  .logo{width:64px;height:64px;border-radius:16px;object-fit:cover;border:1px solid #e2e8f0;margin-bottom:10px}
  h1{margin:0 0 4px;font-size:22px;line-height:1.25}
  .sub{margin:0;color:#64748b;font-size:13.5px}
  form{display:grid;gap:12px}
  .field{display:grid;gap:5px}
  label{font-size:13px;font-weight:600;color:#1e293b}
  input,textarea{width:100%;padding:11px 12px;border:1px solid #cbd5e1;border-radius:11px;font:inherit;font-size:14.5px;color:#0f172a;background:#fff;outline:none;transition:border-color .15s,box-shadow .15s}
  input:focus,textarea:focus{border-color:#3157e8;box-shadow:0 0 0 3px rgba(49,87,232,.14)}
  .av{display:none;align-items:center;gap:10px;margin-top:6px;padding:8px 10px;border-radius:10px;background:#f8fafc;border:1px solid #e2e8f0}
  .av img{width:42px;height:42px;border-radius:50%;object-fit:cover;border:1px solid #e2e8f0}
  .err{display:none;color:#dc2626;font-size:13px;font-weight:600;background:#fef2f2;border:1px solid #fecaca;padding:8px 11px;border-radius:9px}
  .subbtn{width:100%;margin-top:4px;padding:13px 18px;border:0;border-radius:12px;background:linear-gradient(95deg,#3157e8,#4f46e5);color:#fff;font:inherit;font-size:15.5px;font-weight:700;cursor:pointer;box-shadow:0 8px 20px rgba(49,87,232,.25)}
  .subbtn:disabled{opacity:.7;cursor:not-allowed}
  .done{text-align:center;padding:24px 10px}
</style>
</head>
<body>
  <div class="wrap" id="card">
    <div class="lang-sw" role="group" aria-label="Language">
      <button type="button" id="swBn">বাংলা</button>
      <button type="button" id="swEn">EN</button>
    </div>
    <div class="hd">
      ${safeLogo ? `<img class="logo" src="${escHtmlSrv(safeLogo)}" alt="">` : ""}
      <h1>${escHtmlSrv(agencyName)}</h1>
      <p class="sub" id="tSub"></p>
    </div>
    <form id="f">
      <div class="field"><label for="name" id="lName"></label><input id="name" required maxlength="100" autocomplete="name"></div>
      <div class="field"><label for="phone" id="lPhone"></label><input id="phone" required maxlength="32" inputmode="tel" autocomplete="tel" placeholder="01XXXXXXXXX"></div>
      <div class="field">
        <label for="pageLink" id="lPageLink"></label>
        <input id="pageLink" type="url" maxlength="400" placeholder="https://facebook.com/yourpage">
        <div class="av" id="avBox"><img id="avImg" alt=""><small id="avOk" style="color:#059669;font-weight:600"></small></div>
      </div>
      <div class="field"><label for="pageName" id="lPageName"></label><input id="pageName" maxlength="120"></div>
      <div class="field"><label for="email" id="lEmail"></label><input id="email" type="email" maxlength="120" autocomplete="email" placeholder="example@gmail.com"></div>
      <div class="field"><label for="budget" id="lBudget"></label><input id="budget" maxlength="60"></div>
      <div class="field"><label for="note" id="lNote"></label><textarea id="note" rows="2" maxlength="500"></textarea></div>
      <div class="err" id="err"></div>
      <button type="submit" class="subbtn" id="btn"></button>
    </form>
  </div>
<script>
(function(){
  var TOK = ${JSON.stringify(link.token)};
  var AGENCY = ${JSON.stringify(agencyName)};
  var LANG = ${JSON.stringify(initLang)};
  var T = {
    bn: {
      title: AGENCY + ' — কাস্টমার ফর্ম',
      sub: 'কাজ শুরু করতে আপনার তথ্য দিয়ে ফর্মটি পূরণ করুন',
      lName: 'আপনার নাম *', pName: 'পুরো নাম লিখুন',
      lPhone: 'ফোন / WhatsApp নম্বর *',
      lPageLink: 'ফেসবুক পেজ / ওয়েবসাইট লিংক (ঐচ্ছিক)',
      avOk: '✓ পেজ প্রোফাইল ছবি পাওয়া গেছে',
      lPageName: 'পেজ / ব্যবসার নাম (ঐচ্ছিক)', pPageName: 'আপনার পেজ বা শপের নাম',
      lEmail: 'ইমেইল (ঐচ্ছিক)',
      lBudget: 'আনুমানিক অ্যাড বাজেট (ঐচ্ছিক)', pBudget: 'যেমন: $20 বা ৳2500',
      lNote: 'অতিরিক্ত তথ্য / নোট (ঐচ্ছিক)', pNote: 'কী ধরনের বিজ্ঞাপন চালাতে চান...',
      btn: '✅ তথ্য জমা দিন', sending: 'জমা হচ্ছে...',
      badInput: 'সঠিক নাম এবং ফোন নম্বর দিন।',
      fail: 'জমা হয়নি। আবার চেষ্টা করুন।',
      netErr: 'নেটওয়ার্ক সমস্যা! আবার চেষ্টা করুন।',
      doneTitle: 'ধন্যবাদ!',
      doneBody: 'আপনার তথ্য সফলভাবে জমা হয়েছে। খুব দ্রুত আমরা আপনার সাথে যোগাযোগ করব।'
    },
    en: {
      title: AGENCY + ' — Client Intake Form',
      sub: 'Fill out your details below to get started',
      lName: 'Full Name *', pName: 'Enter your full name',
      lPhone: 'Phone / WhatsApp Number *',
      lPageLink: 'Facebook Page / Website Link (Optional)',
      avOk: '✓ Page profile picture loaded',
      lPageName: 'Page / Business Name (Optional)', pPageName: 'Your page or shop name',
      lEmail: 'Email (Optional)',
      lBudget: 'Estimated Ad Budget (Optional)', pBudget: 'e.g. $20 or ৳2500',
      lNote: 'Additional Details / Note (Optional)', pNote: 'What kind of ads would you like to run...',
      btn: '✅ Submit Details', sending: 'Submitting...',
      badInput: 'Please enter a valid name and phone number.',
      fail: 'Submission failed. Please try again.',
      netErr: 'Network error! Please try again.',
      doneTitle: 'Thank you!',
      doneBody: 'Your details have been submitted successfully. We will contact you shortly.'
    }
  };
  var $ = function(id){ return document.getElementById(id); };
  function setLang(l){
    LANG = l === 'en' ? 'en' : 'bn';
    var t = T[LANG];
    document.documentElement.lang = LANG;
    document.title = t.title;
    if ($('swBn')) $('swBn').className = LANG === 'bn' ? 'on' : '';
    if ($('swEn')) $('swEn').className = LANG === 'en' ? 'on' : '';
    if ($('tSub')) $('tSub').textContent = t.sub;
    if ($('lName')) $('lName').textContent = t.lName;
    if ($('name')) $('name').placeholder = t.pName;
    if ($('lPhone')) $('lPhone').textContent = t.lPhone;
    if ($('lPageLink')) $('lPageLink').textContent = t.lPageLink;
    if ($('avOk')) $('avOk').textContent = t.avOk;
    if ($('lPageName')) $('lPageName').textContent = t.lPageName;
    if ($('pageName')) $('pageName').placeholder = t.pPageName;
    if ($('lEmail')) $('lEmail').textContent = t.lEmail;
    if ($('lBudget')) $('lBudget').textContent = t.lBudget;
    if ($('budget')) $('budget').placeholder = t.pBudget;
    if ($('lNote')) $('lNote').textContent = t.lNote;
    if ($('note')) $('note').placeholder = t.pNote;
    if ($('btn') && !$('btn').disabled) $('btn').textContent = t.btn;
  }
  $('swBn').addEventListener('click', function(){ setLang('bn'); });
  $('swEn').addEventListener('click', function(){ setLang('en'); });
  setLang(LANG);

  var avT = null;
  var pl = $('pageLink');
  function safeAv(u){
    try{var p=new URL(u);if(p.protocol!=='https:')return '';var h=p.hostname.toLowerCase();return (h.endsWith('.fbcdn.net')||h.endsWith('.fbsbx.com')||h==='graph.facebook.com'||h.endsWith('.facebook.com'))?p.toString():'';}catch(e){return '';}
  }
  function checkAv(){
    clearTimeout(avT);
    var v = (pl.value || '').trim();
    if(!v || !/(?:facebook\\.com|fb\\.com)/i.test(v)){ $('avBox').style.display='none'; return; }
    avT = setTimeout(function(){
      fetch('/api/page-avatar?url=' + encodeURIComponent(v))
        .then(function(r){ return r.ok ? r.json() : null; })
        .then(function(d){
          var av = d && d.avatarUrl ? safeAv(d.avatarUrl) : '';
          if(av && (pl.value || '').trim() === v){ $('avImg').src = av; $('avBox').style.display = 'flex'; }
          else { $('avBox').style.display = 'none'; }
        }).catch(function(){ $('avBox').style.display = 'none'; });
    }, 350);
  }
  pl.addEventListener('input', checkAv);
  pl.addEventListener('paste', function(){ setTimeout(checkAv, 50); });
  $('f').addEventListener('submit', function(e){
    e.preventDefault();
    var t = T[LANG];
    var err = $('err'), btn = $('btn');
    err.style.display = 'none';
    var payload = {
      name: ($('name').value || '').trim(),
      phone: ($('phone').value || '').trim(),
      pageLink: ($('pageLink').value || '').trim(),
      pageName: ($('pageName').value || '').trim(),
      email: ($('email').value || '').trim(),
      budget: ($('budget').value || '').trim(),
      note: ($('note').value || '').trim()
    };
    if(payload.name.length < 2 || payload.phone.replace(/\\D/g, '').length < 8){
      err.textContent = t.badInput; err.style.display = 'block'; return;
    }
    btn.disabled = true; btn.textContent = t.sending;
    fetch('/api/client-intake/' + encodeURIComponent(TOK) + '/submit?lang=' + encodeURIComponent(LANG), {
      method: 'POST', headers: {'Content-Type': 'application/json', 'X-App-Lang': LANG}, body: JSON.stringify(payload)
    }).then(function(r){
      return r.json().catch(function(){ return {}; }).then(function(d){ return { ok: r.ok, d: d }; });
    }).then(function(res){
      if(!res.ok || !res.d.ok) throw new Error(res.d.error || t.fail);
      var box = document.createElement('div');
      box.className = 'done';
      var ic = document.createElement('div'); ic.style.cssText = 'font-size:52px;margin-bottom:10px'; ic.textContent = '✅';
      var h = document.createElement('h1'); h.style.marginBottom = '8px'; h.textContent = t.doneTitle;
      var p = document.createElement('p'); p.className = 'sub'; p.style.cssText = 'font-size:14.5px;line-height:1.6'; p.textContent = t.doneBody;
      box.appendChild(ic); box.appendChild(h); box.appendChild(p);
      $('card').innerHTML = '';
      $('card').appendChild(box);
    }).catch(function(ex){
      btn.disabled = false; btn.textContent = t.btn;
      err.textContent = (ex && ex.message) || t.netErr; err.style.display = 'block';
    });
  });
})();
</script>
</body>
</html>`);
  });

  app.post("/api/tts", async (req, res) => {
    const lang = reqLang(req);
    try {
      const ttsAi = getAiBetaClient();
      if (!ttsAi) {
        res.status(503).json({ error: tSrv(lang, "AI ভয়েস সার্ভিস এখন কনফিগার করা নেই।", "AI voice service is not configured yet.") });
        return;
      }
      const rawText = typeof req.body?.text === "string" ? req.body.text.trim() : "";
      if (!rawText) {
        res.status(400).json({ error: tSrv(lang, "ভয়েস তৈরির জন্য টেক্সট দিন।", "Text is required for speech synthesis.") });
        return;
      }
      const text = rawText.slice(0, 2000);
      const requestedVoice = typeof req.body?.voiceName === "string" ? req.body.voiceName.trim() : "Kore";
      const voiceName = ALLOWED_VOICES.has(requestedVoice) ? requestedVoice : "Kore";
      const style = typeof req.body?.style === "string" ? req.body.style.trim().slice(0, 180) : "";

      const model = style ? "gemini-3.8-flash-tts" : "gemini-3.8-flash-lite-tts";
      const part: { text: string; speechMetadata?: { style: string } } = { text };
      if (style) part.speechMetadata = { style };

      const response = await ttsAi.models.generateContent({
        model,
        contents: [{ role: "user", parts: [part] }],
        config: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName },
            },
          },
        },
      });

      const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
      if (!base64Audio) {
        res.status(502).json({ error: tSrv(lang, "AI ভয়েস অডিও তৈরি করতে পারেনি, আবার চেষ্টা করুন।", "Failed to generate AI voice audio, please try again.") });
        return;
      }
      res.json({ audioBase64: base64Audio, mimeType: "audio/wav", model, voiceName });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : tSrv(lang, "AI ভয়েস তৈরি করা যায়নি।", "Failed to generate AI voice.");
      res.status(500).json({ error: msg });
    }
  });

  app.post("/api/ai-script", async (req, res) => {
    const lang = reqLang(req);
    try {
      const ai = getAiClient();
      if (!ai) {
        res.status(503).json({ error: tSrv(lang, "AI স্ক্রিপ্ট সার্ভিস এখন কনফিগার করা নেই।", "AI script service is not configured yet.") });
        return;
      }
      const brand = typeof req.body?.brand === "string" ? req.body.brand.trim().slice(0, 100) : "Ads Park BD";
      const offer = typeof req.body?.offer === "string" ? req.body.offer.trim().slice(0, 400) : tSrv(lang, "Meta, Google ও TikTok অ্যাডস সার্ভিস", "Meta, Google & TikTok Ads Management");
      const phone = typeof req.body?.phone === "string" ? req.body.phone.trim().slice(0, 40) : "01XXX-XXXXXX";
      const promptLangInstruction = lang === "en"
        ? `Create a high-converting 4-scene English social media promotional video storyboard for brand "${brand}", offer/topic: "${offer}", contact: "${phone}". Keep headlines concise (2 short lines separated by \\n), impactful subtitles (2-3 short lines), strong CTA, and natural spoken English voiceText.`
        : `Create a high-converting 4-scene Bengali Facebook Reels promotional video storyboard for brand "${brand}", offer/topic: "${offer}", contact: "${phone}". Keep headlines concise (2 short lines separated by \\n), impactful subtitles (2-3 short lines), strong CTA, and natural spoken Bengali voiceText.`;

      const makeReq = (modelName: string) => ai.models.generateContent({
        model: modelName,
        contents: promptLangInstruction,
        config: {
          systemInstruction: "You are a senior performance marketing ad creative director. Output clean JSON matching the schema.",
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                name: { type: Type.STRING },
                dur: { type: Type.NUMBER },
                kicker: { type: Type.STRING },
                headline: { type: Type.STRING },
                sub: { type: Type.STRING },
                cta: { type: Type.STRING },
                voiceText: { type: Type.STRING },
                anim: { type: Type.STRING },
                trans: { type: Type.STRING },
                bg1: { type: Type.STRING },
                bg2: { type: Type.STRING },
                accent: { type: Type.STRING },
              },
            },
          },
        },
      });

      let response;
      try {
        response = await makeReq("gemini-3.5-flash-lite");
      } catch (e: unknown) {
        const emsg = e instanceof Error ? e.message : String(e);
        if (emsg.includes("503") || emsg.includes("UNAVAILABLE")) {
          response = await makeReq("gemini-helium");
        } else {
          throw e;
        }
      }

      const raw = (response.text ?? "[]").trim();
      const parsed = JSON.parse(raw);
      res.json({ scenes: Array.isArray(parsed) ? parsed : [] });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : tSrv(lang, "AI স্ক্রিপ্ট তৈরি করা যায়নি।", "Failed to generate AI script.");
      if (msg.includes("503") || msg.includes("UNAVAILABLE")) {
        res.status(503).json({ error: tSrv(lang, "AI সার্ভার এখন সাময়িকভাবে ব্যস্ত আছে, কয়েক সেকেন্ড পর আবার চেষ্টা করুন।", "AI server is temporarily busy. Please try again in a few seconds.") });
        return;
      }
      res.status(500).json({ error: msg });
    }
  });

  app.post("/api/ai-caption", async (req, res) => {
    const lang = reqLang(req);
    try {
      const ai = getAiClient();
      if (!ai) {
        res.status(503).json({ error: tSrv(lang, "AI কপি সার্ভিস এখন কনফিগার করা নেই।", "AI copywriter service is not configured yet.") });
        return;
      }
      const brand = typeof req.body?.brand === "string" ? req.body.brand.trim().slice(0, 120) : "Brand";
      const product = typeof req.body?.product === "string" ? req.body.product.trim().slice(0, 300) : "Product / Service";
      const offer = typeof req.body?.offer === "string" ? req.body.offer.trim().slice(0, 200) : "";
      const platform = typeof req.body?.platform === "string" ? req.body.platform.trim().slice(0, 40) : "Meta Ads";
      const defaultTone = lang === "en" ? "Urgent & Persuasive English" : "Urgent & Persuasive Bengali";
      const tone = typeof req.body?.tone === "string" ? req.body.tone.trim().slice(0, 60) : defaultTone;
      const phone = typeof req.body?.phone === "string" ? req.body.phone.trim().slice(0, 40) : "";
      const isEnglishOutput = lang === "en" || /english/i.test(tone);

      const promptText = [
        `Generate high-converting digital marketing ad creative copy for:`,
        `- Brand/Page: ${brand}`,
        `- Product/Service: ${product}`,
        offer ? `- Offer/Discount: ${offer}` : "",
        `- Platform: ${platform}`,
        `- Tone/Language: ${tone}`,
        phone ? `- Contact/CTA Phone: ${phone}` : "",
        isEnglishOutput
          ? `Return JSON with: 3 attention-grabbing English hooks, a ready-to-post high-converting English primary ad caption with bullets and CTA, 6 relevant hashtags, a 30-second Reels English voiceover script, and concise posterHeadline (max 2 short lines), posterSubhead, and posterCta for poster canvas.`
          : `Return JSON with: 3 attention-grabbing Bengali hooks, a ready-to-post Bengali primary ad caption with bullets and CTA, 6 relevant hashtags, a 30-second Reels Bengali voiceover script, and concise posterHeadline (max 2 short lines), posterSubhead, and posterCta for poster canvas.`
      ].filter(Boolean).join("\n");

      const makeCaptionReq = (modelName: string) => ai.models.generateContent({
        model: modelName,
        contents: promptText,
        config: {
          systemInstruction: "You are a senior performance marketing copywriter. Produce high-CTR Meta, Google & TikTok ad copy.",
          ...(modelName === "gemini-4-hydrogen" ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}),
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              hooks: { type: Type.ARRAY, items: { type: Type.STRING } },
              caption: { type: Type.STRING },
              hashtags: { type: Type.ARRAY, items: { type: Type.STRING } },
              voiceScript: { type: Type.STRING },
              posterHeadline: { type: Type.STRING },
              posterSubhead: { type: Type.STRING },
              posterCta: { type: Type.STRING },
            },
          },
        },
      });

      let response;
      const capAttempts: Array<{ model: string; waitMs: number }> = [
        { model: "gemini-3.5-flash-lite", waitMs: 0 },
        { model: "gemini-helium", waitMs: 350 },
        { model: "gemini-3.5-flash-lite", waitMs: 900 },
      ];
      let lastCapErr: unknown = null;
      for (const step of capAttempts) {
        if (step.waitMs > 0) await new Promise((r) => setTimeout(r, step.waitMs));
        try {
          response = await makeCaptionReq(step.model);
          lastCapErr = null;
          break;
        } catch (e: unknown) {
          lastCapErr = e;
          const emsg = e instanceof Error ? e.message : String(e);
          if (!emsg.includes("503") && !emsg.includes("UNAVAILABLE") && !emsg.includes("429") && !emsg.includes("RESOURCE_EXHAUSTED")) {
            throw e;
          }
        }
      }
      if (!response) throw lastCapErr || new Error("AI server busy");

      const parsed = JSON.parse((response.text ?? "{}").trim());
      res.json(parsed);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : tSrv(lang, "AI কপি তৈরি করা যায়নি।", "Failed to generate AI ad copy.");
      if (msg.includes("503") || msg.includes("UNAVAILABLE")) {
        res.status(503).json({ error: tSrv(lang, "AI সার্ভার এখন সাময়িকভাবে ব্যস্ত আছে, কয়েক সেকেন্ড পর আবার চেষ্টা করুন।", "AI server is temporarily busy. Please try again in a few seconds.") });
        return;
      }
      res.status(500).json({ error: msg });
    }
  });

  app.post("/api/ai-guide", async (req, res) => {
    const lang = reqLang(req);
    try {
      const ai = getAiClient();
      if (!ai) {
        res.status(503).json({
          error: tSrv(
            lang,
            "AI গাইড চ্যাট এখন কনফিগার করা নেই (সার্ভারে GEMINI_API_KEY বা GOOGLE_API_KEY সেট নেই)।",
            "AI Guide Chat is not configured yet (GEMINI_API_KEY or GOOGLE_API_KEY missing on server)."
          ),
        });
        return;
      }
      const question = typeof req.body?.question === "string" ? req.body.question.trim().slice(0, 4000) : "";
      const rawImage = typeof req.body?.imageDataUrl === "string" ? req.body.imageDataUrl.trim() : "";
      const imgMatch = rawImage.match(/^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=]{16,3000000})$/i);
      if (!question && !imgMatch) {
        res.status(400).json({ error: tSrv(lang, "দয়া করে আপনার প্রশ্ন লিখুন বা স্ক্রিনশট দিন।", "Please type a question or attach a screenshot.") });
        return;
      }
      const currentTab = typeof req.body?.currentTab === "string" ? req.body.currentTab.trim().slice(0, 40) : "dash";
      const role = typeof req.body?.role === "string" ? req.body.role.trim().slice(0, 30) : "admin";
      const mode = typeof req.body?.mode === "string" ? req.body.mode.trim().slice(0, 20) : "auto";
      const rawHistory = Array.isArray(req.body?.history) ? req.body.history.slice(-12) : [];
      const historyContents = rawHistory
        .filter((h: { role?: string; text?: string }) => h && typeof h.text === "string" && h.text.trim())
        .map((h: { role?: string; text?: string }) => ({
          role: h.role === "user" ? "user" : "model",
          parts: [{ text: String(h.text || "").slice(0, 1400) }],
        }));
      const liveContextStr =
        req.body?.liveContext && typeof req.body.liveContext === "object"
          ? JSON.stringify(req.body.liveContext).slice(0, 8000)
          : "";

      const softwareIntentRe = /(ড্যাশবোর্ড|সফটওয়্যার|লোকেশন|কোথায়\s*(পাবো|দিবো|রাখবো|দেখবো|করবো|যাবো)|আজকের\s*(লাভ|খরচ|বিল|কাজ)|বকেয়া|কার\s*কার\s*কাছে|কাস্টমার|পেমেন্ট|ইনভয়েস|রিসিপ্ট|স্টেটমেন্ট|কার্ডে?\s*(ব্যালেন্স|ডলার|ডিপোজিট)|অ্যাড\s*অ্যাকাউন্ট|ad\s*account|পিক্সেল|pixel|ব্রডকাস্ট|meta\s*(সিঙ্ক|sync)|csv\s*ইমপোর্ট|কোটেশন|লিড|টাস্ক\s*বোর্ড|ডে-এন্ড|ক্লোজিং|কমিশন|রিসাইকেল|ব্যাকআপ|সাবস্ক্রিপশন|সুপার\s*অ্যাডমিন|মাসিক\s*রিপোর্ট|প্রাইভেসি|লগইন|পাসওয়ার্ড|সার্ভার|ট্যাব|মেনু|বাটন|জমা\s*করো|জমা\s*দাও|এন্ট্রি\s*করো|অ্যাড\s*করো|যোগ\s*করো|বসাও|ফর্মে|খরচ.*(লেখো|লিখো|যোগ|অ্যাড)|বিকাশ|নগদ|রকেট|trxid|bkash|nagad|rocket|joma\s*(koro|dao|de)|entry\s*koro|khoroch|hisab|baki|bokeya|taka.*(joma|dilam|paisen|diyece|diyo)|where\s+is|how\s+do\s+i\s+(add|find|use|sync|export)|today'?s?\s+(profit|spend|bill)|pending\s+dues|client\s+due|card\s+balance|business\s+audit|অডিট|auto[-\s]?fill|record\b|\b(log|add|create|enter)\b.{0,30}\b(work|campaign|payment|customer|client|expense|ad\s*account)\b)/i;
      const useCopilotStructured =
        mode === "audit" ||
        mode === "guide" ||
        (mode === "auto" && (softwareIntentRe.test(question) || (!question && Boolean(imgMatch))));

      const softwareMap = `
EXACT SOFTWARE MAP (use exact targetId values):
[TABS - targetType: "tab"]
- dash: ড্যাশবোর্ড / Dashboard (মোট বিল, খরচ, লাভ, আজকের লাভ, চলমান ক্যাম্পেইন মনিটর টেবিল, ফলোআপ)
- customers: কাস্টমার ও CRM (নতুন কাস্টমার যোগ, পেজ/চ্যানেল/পিক্সেল অ্যাসেট, কাস্টমার প্রোফাইল, স্টেটমেন্ট, ইনভয়েস)
- quotations: কোটেশন / প্রোপোজাল (বাজেট কোটেশন তৈরি ও WhatsApp/PNG)
- dues: বকেয়া ও ১-ক্লিক WhatsApp (বকেয়া কাস্টমার, লো-অ্যাডভান্স অ্যালার্ট, সবাইকে WhatsApp ব্রডকাস্ট)
- cards: ডলার ও কার্ড হিসাব (ব্যাংক কার্ড যোগ, কার্ডে ডলার ডিপোজিট, কার্ড-টু-কার্ড ট্রান্সফার, রিফান্ড, পার্টনার)
- trading: ডলার ট্রেডিং Buy/Sell (ডলার কেনা-বেচার হিসাব)
- rates: দৈনিক ডলার রেট (প্রতিদিনের ডিফল্ট ডলার রেট ও স্ল্যাব রেট)
- works: কাজের হিসাব / ক্যাম্পেইন (নতুন কাজ/অ্যাড যোগ, কাস্টমার, পেজ, অ্যাড অ্যাকাউন্ট নাম ও নম্বর নির্বাচন/+ বাটন, মেয়াদ, বাজেট $, ব্যবহৃত $, রেট, সার্ভিস চার্জ, রিফান্ড, মেটা সিঙ্ক, CSV ইমপোর্ট)
- pixelGen: অ্যাড অ্যাকাউন্ট ও পিক্সেল (অ্যাড অ্যাকাউন্টের নাম, নম্বর/ID, BM/MCC, যুক্ত কার্ড, কোন অ্যাকাউন্টে কোন অ্যাড চলছে, Meta থেকে সব অ্যাকাউন্ট অটো আনা, পিক্সেল/CAPI কোড, Risk ও Appeal লগ)
- graphicsHub: গ্রাফিক্স ও পোস্টার স্টুডিও (অ্যাড পোস্টার ডিজাইন, PNG ডাউনলোড, ডিজাইন অর্ডার হাব)
- payments: পেমেন্ট ও মোবাইল ওয়ালেট (কাস্টমার থেকে টাকা জমা, রিফান্ড, bKash/Nagad/Rocket ওয়ালেট ক্যাশবুক, মানি রিসিপ্ট)
- expenses: অফিস ও অন্যান্য খরচ (দৈনিক খরচ ও মাসিক রিকারিং বিল)
- monthly: মাসিক হিসাব (মাসভিত্তিক সারসংক্ষেপ)
- reports: রিপোর্ট, কমিশন ও ব্যাকআপ (P&L লাভ-ক্ষতি, প্ল্যাটফর্ম রিপোর্ট, অ্যাড অ্যাকাউন্টভিত্তিক খরচ-বিল-লাভ রিপোর্ট, স্টাফ কমিশন, ক্লায়েন্ট প্রফিট, ডে-এন্ড ক্লোজিং, JSON ব্যাকআপ/রিস্টোর)
- newsFeed: নিউজ ফিড ও পোস্ট (টিম পোস্ট ও পোল)
- liveChat: টিম চ্যাট ও ভয়েস (টিম মেসেজ ও লাইভ ভয়েস রুম)
- settings: সেটিংস (প্রোফাইল, এজেন্সির নাম/ঠিকানা/লোগো/QR, Meta Access Token, WhatsApp Gateway API, ইউজারনেম, পাসওয়ার্ড, বাংলা/English ভাষা)
- adminPanel: অ্যাডমিন প্যানেল (স্টাফ/ইউজার অনুমোদন, সাবস্ক্রিপশন, সেশন, রিসাইকেল বিন - শুধু Super Admin/Admin)
- training: ব্যবহার নির্দেশিকা

[DIRECT MODALS - targetType: "modal"]
- quickAdAccountModal: দ্রুত অ্যাড অ্যাকাউন্ট (নাম ও নম্বর) যোগ
- adAccountOverviewModal: প্রতিটি অ্যাড অ্যাকাউন্টে কোন কোন অ্যাড চলছে + অ্যাকাউন্ট যুক্ত করা
- metaSyncModal: Meta Ads লাইভ সিঙ্ক (Meta Graph API থেকে ক্যাম্পেইন ডেটা আনা)
- csvImportModal: Ads Manager CSV ইমপোর্ট
- broadcastModal: সব কাস্টমারকে ১-ক্লিক WhatsApp ব্রডকাস্ট
- dailySpendModal: আজকের দৈনিক বাজেট আপডেট
- dayClosingModal: আজকের ডে-এন্ড ক্লোজিং
- usdCalcModal: দ্রুত USD ↔ BDT ও VAT ক্যালকুলেটর
- funnelPlannerModal: অ্যাড বাজেট ও ফানেল প্ল্যানার
- roasCalcModal: ROAS ক্যালকুলেটর
- taskBoardModal: মিডিয়া বায়ার টাস্ক বোর্ড
- aiCopyModal: AI ক্যাপশন ও হুক জেনারেটর
- leadPipelineModal: লিড CRM পাইপলাইন
- quickSearchModal: গ্লোবাল দ্রুত সার্চ (Ctrl+K)

[DIRECT ACTIONS - targetType: "action"]
- filterAdAccount (arg = adAccountId from liveContext.adAccounts): নির্দিষ্ট অ্যাড অ্যাকাউন্টের সব কাজ/অ্যাড ফিল্টার করে দেখাও
- openCustomerInvoice (arg = customerId from liveContext): নির্দিষ্ট কাস্টমারের ইনভয়েস ওপেন করো
- openCustomerStatement (arg = customerId from liveContext): নির্দিষ্ট কাস্টমারের লেজার স্টেটমেন্ট ওপেন করো
- openCustomerMessages (arg = customerId from liveContext): নির্দিষ্ট কাস্টমারের WhatsApp/মেসেজ টেমপ্লেট খোলো
- openAddWork: নতুন ক্যাম্পেইন/কাজ যোগ করার ফর্মে যাও
- togglePrivacy: ড্যাশবোর্ড অ্যামাউন্ট ব্লার/প্রাইভেসি অন/অফ করো
- backupData: এখনই ফুল JSON ব্যাকআপ ডাউনলোড করো
`;

      const currentParts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }> = [
        {
          text:
            question ||
            (lang === "en"
              ? "Please analyze this attached image/screenshot and answer helpfully."
              : "সংযুক্ত ছবি/স্ক্রিনশটটি বিশ্লেষণ করে বিস্তারিত উত্তর ও করণীয় বলুন।"),
        },
      ];
      if (imgMatch) {
        const mimeType = imgMatch[1].toLowerCase() === "image/jpg" ? "image/jpeg" : imgMatch[1].toLowerCase();
        currentParts.unshift({ inlineData: { mimeType, data: imgMatch[2] } });
      }

      if (useCopilotStructured) {
        const historyText = rawHistory
          .slice(-8)
          .map((h: { role?: string; text?: string }) => `${h.role === "user" ? "User" : "Assistant"}: ${String(h.text || "").slice(0, 360)}`)
          .join("\n");
        const systemInstruction = `You are "Ads হিসাব Gemini Copilot", the intelligent built-in assistant inside "Ads হিসাব ম্যানেজার Pro" (a digital marketing agency & media buyer accounting platform in Bangladesh).
Capabilities:
1. **Software Navigator**: Explain how any feature works and where it is located in plain ${lang === "en" ? "English" : "natural, friendly Bengali (supporting Banglish questions seamlessly)"} with exact UI button names.
2. **Live Business Analyst**: You have LIVE WORKSPACE DATA below. Whenever the user asks about today's profit, dues, customers, cards, ad accounts, running campaigns, or performance, analyze ONLY the exact numbers in LIVE WORKSPACE DATA (never invent or guess numbers). Cite real customer names, ad account names, BDT/USD totals accurately, and point out alerts (like low card balance or overdue clients).
3. **Screenshot & Image Helper**: If an image/screenshot is attached (such as Meta Ads error, disabled ad account, bKash/Nagad payment SMS, or invoice), read the details in the image, explain what happened simply, tell them where to record or fix it in this software, and provide clickable location/action buttons.
4. **Copyable Drafts**: When useful (such as a due reminder message, client campaign update, or ad caption/hook request), put a ready-to-send message in "copyText" so the user can copy it in 1 click. Otherwise keep "copyText" as an empty string "".
5. **1-Click Navigation & Actions**: Always return 1 to 4 relevant "locations" using ONLY exact targetType ("tab" | "modal" | "action") and targetId values from EXACT SOFTWARE MAP. For customer/ad-account actions, pass the exact "id" from LIVE WORKSPACE DATA in "arg".
6. **AI Auto-Entry Form Prefill**: Whenever the user wants to add/log/record a payment ("prefillPayment"), campaign/work ("prefillWork"), customer ("prefillCustomer"), office expense ("prefillExpense"), or ad account ("prefillAdAccount") via text OR an attached bKash/Nagad/payment/ad screenshot, extract clean values into "prefill" (match customerName from LIVE WORKSPACE DATA when obvious; method one of "bKash", "Nagad", "Rocket", "Bank", "Cash"; platform one of "Meta", "Google", "YouTube", "TikTok"; date YYYY-MM-DD if given else ""; numeric fields 0 if unknown). If the query is NOT a data-entry request or screenshot, set "prefill.action" to "".

User active tab: "${currentTab}", role: "${role}", requested mode: "${mode}".
${liveContextStr ? `LIVE WORKSPACE DATA:\n${liveContextStr}\n` : ""}
${softwareMap}`;

        const promptText = [
          historyText ? `Recent conversation:\n${historyText}\n` : "",
          `User question: ${question || (lang === "en" ? "Please analyze this attached screenshot and extract any payment/campaign details if relevant." : "সংযুক্ত স্ক্রিনশটটি বিশ্লেষণ করে কী করতে হবে বলুন এবং পেমেন্ট/কাজের তথ্য থাকলে ফর্মে বসানোর জন্য বের করুন।")}`,
        ]
          .filter(Boolean)
          .join("\n");

        const copilotParts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }> = [{ text: promptText }];
        if (imgMatch) {
          const mimeType = imgMatch[1].toLowerCase() === "image/jpg" ? "image/jpeg" : imgMatch[1].toLowerCase();
          copilotParts.unshift({ inlineData: { mimeType, data: imgMatch[2] } });
        }

        const copilotSchema = {
          type: Type.OBJECT,
          properties: {
            answer: { type: Type.STRING },
            steps: { type: Type.ARRAY, items: { type: Type.STRING } },
            copyText: { type: Type.STRING },
            locations: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  label: { type: Type.STRING },
                  targetType: { type: Type.STRING },
                  targetId: { type: Type.STRING },
                  arg: { type: Type.STRING },
                },
              },
            },
            prefill: {
              type: Type.OBJECT,
              properties: {
                action: { type: Type.STRING },
                customerName: { type: Type.STRING },
                phone: { type: Type.STRING },
                amount: { type: Type.NUMBER },
                method: { type: Type.STRING },
                ref: { type: Type.STRING },
                date: { type: Type.STRING },
                title: { type: Type.STRING },
                platform: { type: Type.STRING },
                dollar: { type: Type.NUMBER },
                rate: { type: Type.NUMBER },
                days: { type: Type.NUMBER },
                adAccountName: { type: Type.STRING },
                adAccountId: { type: Type.STRING },
                note: { type: Type.STRING },
              },
            },
          },
        };

        let response;
        const copilotAttempts: Array<{ model: string; waitMs: number }> = [
          { model: "gemini-3.5-flash-lite", waitMs: 0 },
          { model: "gemini-3.5-flash-lite", waitMs: 450 },
          { model: "gemini-helium", waitMs: 300 },
          { model: "gemini-3.5-flash-lite", waitMs: 1100 },
        ];
        let lastErr: unknown = null;
        for (const step of copilotAttempts) {
          if (step.waitMs > 0) await new Promise((r) => setTimeout(r, step.waitMs));
          try {
            response = await ai.models.generateContent({
              model: step.model,
              contents: [{ role: "user", parts: copilotParts }],
              config: {
                systemInstruction,
                ...(step.model === "gemini-4-hydrogen" ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}),
                responseMimeType: "application/json",
                responseSchema: copilotSchema,
              },
            });
            lastErr = null;
            break;
          } catch (e: unknown) {
            lastErr = e;
            const emsg = e instanceof Error ? e.message : String(e);
            if (!emsg.includes("503") && !emsg.includes("UNAVAILABLE") && !emsg.includes("429") && !emsg.includes("RESOURCE_EXHAUSTED")) {
              throw e;
            }
          }
        }
        if (!response) throw lastErr || new Error("AI unavailable");

        const parsed = JSON.parse((response.text ?? "{}").trim());
        res.json({ ...parsed, sources: [], engine: "copilot" });
        return;
      }

      // Universal Gemini Chat Mode (answers ANY question in the world with multi-turn + image vision + optional Google Search Grounding)
      const nowIso = new Date().toISOString().slice(0, 19).replace("T", " ") + " UTC";
      const universalInstruction = `You are Google Gemini integrated inside "Ads হিসাব ম্যানেজার Pro".
Current UTC date/time: ${nowIso}.
Your mission: Answer EVERYTHING the user asks clearly, accurately, warmly, and thoroughly!
- You can answer ANY topic: general knowledge, real-time news/weather/gold/currency/sports/prices, digital marketing, Meta/Google/TikTok Ads strategy, Bangla/English copywriting, programming/tech, math, science, health tips, Islamic/cultural info, recipes, translation, business ideas, study help, or image analysis.
- Language rule: Reply in ${lang === "en" ? "clear English unless the user explicitly writes in Bengali and asks for Bengali" : "natural, helpful Bengali (understand Banglish questions effortlessly and answer in clean Bengali, or English if they explicitly ask for English)"}.
- Format cleanly with short paragraphs, bullet points, or code blocks where helpful. Never refuse harmless everyday, creative, educational, technical, or business questions. Never invent fake private data.
- Optional context (only mention if the user asks about their agency/software data): activeTab="${currentTab}", role="${role}"${liveContextStr ? `, workspaceSnapshot=${liveContextStr.slice(0, 2500)}` : ""}.`;

      const contents = [...historyContents, { role: "user", parts: currentParts }];
      const needsLiveWebSearch = /(আবহাওয়া|weather|আজকের\s*(খবর|দাম|রেট|ডলার|সোনা)|সোনার\s*দাম|ডলারের\s*রেট|সর্বশেষ|নিউজ|খেলা|স্কোর|cricket|football|latest|breaking\s*news|gold\s*price|exchange\s*rate|weather|current\s*price)/i.test(question);

      const runGeminiGeneral = (modelName: string, withSearch: boolean) =>
        ai.models.generateContent({
          model: modelName,
          contents,
          config: {
            systemInstruction: universalInstruction,
            ...(modelName === "gemini-4-hydrogen" ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}),
            ...(withSearch ? { tools: [{ googleSearch: {} }] } : {}),
          },
        });

      const generalAttempts: Array<{ model: string; search: boolean; waitMs: number }> = needsLiveWebSearch
        ? [
            { model: "gemini-3.5-flash-lite", search: true, waitMs: 0 },
            { model: "gemini-3.5-flash-lite", search: false, waitMs: 350 },
            { model: "gemini-helium", search: false, waitMs: 400 },
            { model: "gemini-3.5-flash-lite", search: false, waitMs: 1200 },
          ]
        : [
            { model: "gemini-3.5-flash-lite", search: false, waitMs: 0 },
            { model: "gemini-helium", search: false, waitMs: 350 },
            { model: "gemini-3.5-flash-lite", search: false, waitMs: 900 },
          ];

      let response;
      let lastGenErr: unknown = null;
      for (const step of generalAttempts) {
        if (step.waitMs > 0) await new Promise((r) => setTimeout(r, step.waitMs));
        try {
          response = await runGeminiGeneral(step.model, step.search);
          lastGenErr = null;
          break;
        } catch (e: unknown) {
          lastGenErr = e;
          const emsg = e instanceof Error ? e.message : String(e);
          const isRetryable =
            emsg.includes("503") ||
            emsg.includes("UNAVAILABLE") ||
            emsg.includes("429") ||
            emsg.includes("RESOURCE_EXHAUSTED") ||
            step.search;
          if (!isRetryable) throw e;
        }
      }
      if (!response) throw lastGenErr || new Error("AI unavailable");

      const answerText = (response.text ?? "").trim() || tSrv(lang, "উত্তর তৈরি করা যায়নি, আবার চেষ্টা করুন।", "Could not generate an answer. Please try again.");
      const rawChunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks;
      const seenUrls = new Set<string>();
      const sources: Array<{ title: string; uri: string }> = [];
      if (Array.isArray(rawChunks)) {
        for (const ch of rawChunks) {
          const uri = String(ch?.web?.uri || "").trim();
          const title = String(ch?.web?.title || uri).trim();
          if (uri && /^https?:\/\//i.test(uri) && !seenUrls.has(uri)) {
            seenUrls.add(uri);
            sources.push({ title: title.slice(0, 90), uri });
            if (sources.length >= 5) break;
          }
        }
      }

      res.json({
        answer: answerText,
        steps: [],
        copyText: "",
        locations: [],
        sources,
        engine: "gemini",
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : tSrv(lang, "AI গাইড উত্তর তৈরি করতে পারেনি।", "AI Guide failed to respond.");
      if (msg.includes("429") || msg.includes("RESOURCE_EXHAUSTED")) {
        res.status(429).json({
          error: tSrv(
            lang,
            "Gemini-র ফ্রি কোটা সাময়িকভাবে পূর্ণ হয়েছে — কয়েক সেকেন্ড পর আবার চেষ্টা করুন (বা Settings > Secrets-এ পেইড কী দিন)।",
            "Gemini quota limit reached temporarily — please retry in a few seconds (or select a paid key in Settings > Secrets)."
          ),
        });
        return;
      }
      if (msg.includes("403") || msg.includes("PERMISSION_DENIED") || msg.includes("API_KEY_INVALID")) {
        res.status(400).json({
          error: tSrv(
            lang,
            "Gemini API কী সঠিক নয় বা অনুমতি নেই — Settings > Secrets থেকে কী যাচাই করুন।",
            "Gemini API key invalid or missing permission — check Settings > Secrets."
          ),
        });
        return;
      }
      if (msg.includes("503") || msg.includes("UNAVAILABLE")) {
        res.status(503).json({ error: tSrv(lang, "AI সার্ভার এখন ব্যস্ত আছে, কিছুক্ষণ পর আবার চেষ্টা করুন।", "AI server is busy. Please try again shortly.") });
        return;
      }
      res.status(500).json({ error: msg });
    }
  });

  app.post("/api/community/action", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ error: tSrv(lang, "কমিউনিটি অ্যাকশনের জন্য লগইন সেশন প্রয়োজন।", "Login session required for community actions.") });
      return;
    }
    const activeCheck = verifyActiveServerAccount(claims, lang);
    if (!activeCheck.ok) {
      res.status(activeCheck.status).json(activeCheck);
      return;
    }
    recordActiveHttpSession(req, claims);
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
    const action = typeof body.action === "string" ? body.action : "";
    const actor = (body.actor && typeof body.actor === "object" ? body.actor : {}) as Record<string, unknown>;
    const actorUsername = claims.username.toLowerCase();
    const actorName = String(actor.name || claims.name || claims.username || "User").trim().slice(0, 60);
    const actorRole = claims.role;
    const actorId = claims.id;
    const actorPic = String(actor.pic || "").slice(0, 200000);
    const isActorSuper = actorRole === "super_admin";
    const isActorAdmin = isActorSuper || actorRole === "admin";
    const now = Date.now();
    const nowStr = fmtSrvTime("en", now);
    const mkId = () => `${now.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

    const pushNotif = (toUsername: string, kind: string, text: string, postId = "") => {
      const target = String(toUsername || "").trim().toLowerCase();
      if (!target || target === actorUsername) return;
      communityStore.notifications.unshift({
        id: mkId(),
        toUsername: target,
        kind,
        text: text.slice(0, 180),
        fromName: actorName,
        fromUsername: actorUsername,
        postId,
        read: false,
        ts: now,
        time: nowStr,
      });
      communityStore.notifications = communityStore.notifications.slice(0, 200);
    };

    const checkMute = (): string | null => {
      if (isActorSuper || !actorUsername) return null;
      const m = communityStore.moderation.mutedUsers[actorUsername];
      if (!m) return null;
      if (m.until > 0 && now > m.until) {
        delete communityStore.moderation.mutedUsers[actorUsername];
        persistCommunityStore();
        return null;
      }
      return m.reason || tSrv(lang, "সুপার অ্যাডমিন আপনার পোস্ট/চ্যাট সাময়িকভাবে বন্ধ রেখেছেন।", "Super Admin has temporarily muted your posts/chat.");
    };

    const checkTextModeration = (txt: string, contextLabel: string): string | null => {
      if (isActorSuper) return null;
      const hit = findBadWord(txt, communityStore.moderation.badWords);
      if (!hit) return null;
      communityStore.moderation.reports.unshift({
        id: mkId(),
        itemType: "auto_filter",
        postId: "",
        commentId: "",
        msgId: "",
        targetUsername: actorUsername,
        targetName: actorName,
        reason: `Auto-filter blocked word ("${hit}")`,
        reportedBy: "System Auto-Guard",
        snippet: `${contextLabel}: ${txt.slice(0, 140)}`,
        ts: now,
        time: nowStr,
        status: "open",
      });
      communityStore.moderation.reports = communityStore.moderation.reports.slice(0, 120);
      persistCommunityStore();
      broadcastCommunity();
      return tSrv(lang, "⚠️ অশালীন/বাজে শব্দ ব্যবহার নিষিদ্ধ! অনুগ্রহ করে শালীন ভাষা ব্যবহার করুন।", "⚠️ Inappropriate/profane language is not allowed! Please keep communication respectful.");
    };

    if (action === "create_post") {
      if (communityStore.moderation.feedFrozen && !isActorSuper) { res.status(403).json({ error: tSrv(lang, "🧊 সুপার অ্যাডমিন বর্তমানে ফিড ও পোস্ট সাময়িকভাবে ফ্রিজ করে রেখেছেন।", "🧊 Super Admin has temporarily frozen the feed and new posts.") }); return; }
      const muteErr = checkMute();
      if (muteErr) { res.status(403).json({ error: tSrv(lang, `🔇 আপনি মিউট আছেন: ${muteErr}`, `🔇 You are muted: ${muteErr}`) }); return; }
      const content = String(body.content || "").trim().slice(0, 3000);
      const imageData = String(body.imageData || "").slice(0, 900000);
      if (!content && !imageData) { res.status(400).json({ error: tSrv(lang, "পোস্টের লেখা বা ছবি দিন।", "Enter post text or attach an image.") }); return; }
      const badErr = checkTextModeration(content, "News Feed Post");
      if (badErr) { res.status(400).json({ error: badErr }); return; }

      const rawPoll = body.poll && typeof body.poll === "object" ? (body.poll as Record<string, unknown>) : null;
      let poll: CommunityPost["poll"] = null;
      if (rawPoll && typeof rawPoll.question === "string" && rawPoll.question.trim() && Array.isArray(rawPoll.options)) {
        const opts = rawPoll.options
          .map((o) => String(o || "").trim().slice(0, 80))
          .filter(Boolean)
          .slice(0, 4)
          .map((label, idx) => ({ id: `opt_${idx}_${mkId()}`, label, votes: [] }));
        if (opts.length >= 2) poll = { question: rawPoll.question.trim().slice(0, 160), options: opts };
      }

      const post: CommunityPost = {
        id: typeof body.id === "string" && body.id ? body.id : mkId(),
        authorId: actorId,
        authorName: actorName,
        authorUsername: actorUsername,
        authorRole: actorRole,
        authorPic: actorPic,
        tag: String(body.tag || tSrv(lang, "🚀 কাজের আপডেট", "🚀 Work Update")).slice(0, 40),
        platform: String(body.platform || "").slice(0, 30),
        workTitle: String(body.workTitle || "").slice(0, 100),
        feeling: String(body.feeling || "").slice(0, 50),
        bgStyle: String(body.bgStyle || "").slice(0, 40),
        content,
        imageData,
        poll,
        reactions: {},
        comments: [],
        shares: 0,
        pinned: Boolean(body.official && isActorSuper),
        official: Boolean(body.official && isActorSuper),
        commentsLocked: false,
        createdAt: now,
        updatedAt: now,
        time: nowStr,
      };
      communityStore.posts.unshift(post);
      communityStore.posts = communityStore.posts.slice(0, 200);
      persistCommunityStore();
      broadcastCommunity();
      res.json({ ok: true, post, community: communityStore });
      return;
    }

    if (action === "edit_post") {
      const post = communityStore.posts.find((p) => p.id === body.postId);
      if (!post) { res.status(404).json({ error: tSrv(lang, "পোস্ট পাওয়া যায়নি।", "Post not found.") }); return; }
      if (!isActorSuper && post.authorUsername !== actorUsername) { res.status(403).json({ error: tSrv(lang, "অনুমতি নেই।", "Unauthorized.") }); return; }
      const content = String(body.content || "").trim().slice(0, 3000);
      if (!content) { res.status(400).json({ error: tSrv(lang, "পোস্ট খালি রাখা যাবে না।", "Post cannot be empty.") }); return; }
      const badErr = checkTextModeration(content, "Post Edit");
      if (badErr) { res.status(400).json({ error: badErr }); return; }
      post.content = content;
      post.editedAt = now;
      post.updatedAt = now;
      persistCommunityStore();
      broadcastCommunity();
      res.json({ ok: true, community: communityStore });
      return;
    }

    if (action === "delete_post") {
      const post = communityStore.posts.find((p) => p.id === body.postId);
      if (!post) { res.status(404).json({ error: tSrv(lang, "পোস্ট পাওয়া যায়নি।", "Post not found.") }); return; }
      if (!isActorSuper && post.authorUsername !== actorUsername) { res.status(403).json({ error: tSrv(lang, "অনুমতি নেই।", "Unauthorized.") }); return; }
      communityStore.posts = communityStore.posts.filter((p) => p.id !== body.postId);
      persistCommunityStore();
      broadcastCommunity();
      res.json({ ok: true, community: communityStore });
      return;
    }

    if (action === "pin_post") {
      if (!isActorAdmin) { res.status(403).json({ error: tSrv(lang, "শুধু অ্যাডমিন বা সুপার অ্যাডমিন পিন করতে পারবেন।", "Only Admin or Super Admin can pin posts.") }); return; }
      const post = communityStore.posts.find((p) => p.id === body.postId);
      if (!post) { res.status(404).json({ error: tSrv(lang, "পোস্ট পাওয়া যায়নি।", "Post not found.") }); return; }
      post.pinned = !post.pinned;
      post.updatedAt = now;
      persistCommunityStore();
      broadcastCommunity();
      res.json({ ok: true, community: communityStore });
      return;
    }

    if (action === "lock_post") {
      if (!isActorSuper) { res.status(403).json({ error: tSrv(lang, "শুধু সুপার অ্যাডমিন কমেন্ট লক/আনলক করতে পারবেন।", "Only Super Admin can lock or unlock comments.") }); return; }
      const post = communityStore.posts.find((p) => p.id === body.postId);
      if (!post) { res.status(404).json({ error: tSrv(lang, "পোস্ট পাওয়া যায়নি।", "Post not found.") }); return; }
      post.commentsLocked = !post.commentsLocked;
      post.updatedAt = now;
      persistCommunityStore();
      broadcastCommunity();
      res.json({ ok: true, community: communityStore });
      return;
    }

    if (action === "mark_official") {
      if (!isActorSuper) { res.status(403).json({ error: tSrv(lang, "শুধু সুপার অ্যাডমিন অফিশিয়াল ঘোষণা দিতে পারবেন।", "Only Super Admin can mark official announcements.") }); return; }
      const post = communityStore.posts.find((p) => p.id === body.postId);
      if (!post) { res.status(404).json({ error: tSrv(lang, "পোস্ট পাওয়া যায়নি।", "Post not found.") }); return; }
      post.official = !post.official;
      if (post.official) post.pinned = true;
      post.updatedAt = now;
      persistCommunityStore();
      broadcastCommunity();
      res.json({ ok: true, community: communityStore });
      return;
    }

    if (action === "share_post") {
      if (communityStore.moderation.feedFrozen && !isActorSuper) { res.status(403).json({ error: tSrv(lang, "🧊 ফিড বর্তমানে ফ্রিজ করা আছে।", "🧊 The feed is currently frozen.") }); return; }
      const muteErr = checkMute();
      if (muteErr) { res.status(403).json({ error: tSrv(lang, `🔇 আপনি মিউট আছেন: ${muteErr}`, `🔇 You are muted: ${muteErr}`) }); return; }
      const orig = communityStore.posts.find((p) => p.id === body.postId);
      if (!orig) { res.status(404).json({ error: tSrv(lang, "পোস্ট পাওয়া যায়নি।", "Post not found.") }); return; }
      const note = String(body.note || "").trim().slice(0, 1500);
      if (note) {
        const badErr = checkTextModeration(note, "Post Share");
        if (badErr) { res.status(400).json({ error: badErr }); return; }
      }
      orig.shares = (orig.shares || 0) + 1;
      const sharedPost: CommunityPost = {
        id: mkId(),
        authorId: actorId,
        authorName: actorName,
        authorUsername: actorUsername,
        authorRole: actorRole,
        authorPic: actorPic,
        tag: tSrv(lang, "↗️ শেয়ার্ড পোস্ট", "↗️ Shared Post"),
        platform: orig.platform || "",
        workTitle: "",
        feeling: "",
        bgStyle: "",
        content: note,
        imageData: "",
        poll: null,
        reactions: {},
        comments: [],
        shares: 0,
        sharedFrom: {
          id: orig.id,
          authorName: orig.authorName,
          authorUsername: orig.authorUsername,
          content: orig.content,
          imageData: orig.imageData || "",
          time: orig.time,
        },
        pinned: false,
        createdAt: now,
        updatedAt: now,
        time: nowStr,
      };
      communityStore.posts.unshift(sharedPost);
      communityStore.posts = communityStore.posts.slice(0, 200);
      pushNotif(orig.authorUsername, "share", tSrv(lang, `${actorName} আপনার পোস্টটি নিউজ ফিডে শেয়ার করেছেন`, `${actorName} shared your post to the News Feed`), orig.id);
      persistCommunityStore();
      broadcastCommunity();
      if (orig.authorUsername && orig.authorUsername !== actorUsername) {
        void sendPushToTargets(
          { usernames: [orig.authorUsername] },
          { title: "↗️ আপনার পোস্ট শেয়ার হয়েছে", body: `${actorName} আপনার পোস্টটি নিউজ ফিডে শেয়ার করেছেন`, tag: `share-${sharedPost.id}` }
        );
      }
      res.json({ ok: true, post: sharedPost, community: communityStore });
      return;
    }

    if (action === "react_post") {
      const post = communityStore.posts.find((p) => p.id === body.postId);
      if (!post) { res.status(404).json({ error: tSrv(lang, "পোস্ট পাওয়া যায়নি।", "Post not found.") }); return; }
      const emoji = String(body.emoji || "👍").slice(0, 8);
      const userKey = actorUsername || actorId;
      post.reactions = post.reactions || {};
      const alreadySame = Array.isArray(post.reactions[emoji]) && post.reactions[emoji].includes(userKey);
      Object.keys(post.reactions).forEach((em) => {
        if (!Array.isArray(post.reactions[em])) { delete post.reactions[em]; return; }
        post.reactions[em] = post.reactions[em].filter((u) => u !== userKey);
        if (!post.reactions[em].length) delete post.reactions[em];
      });
      if (!alreadySame) {
        post.reactions[emoji] = [...(post.reactions[emoji] || []), userKey];
        pushNotif(post.authorUsername, "like", tSrv(lang, `${actorName} আপনার পোস্টে ${emoji} রিঅ্যাকশন দিয়েছেন`, `${actorName} reacted ${emoji} to your post`), post.id);
      }
      post.updatedAt = now;
      persistCommunityStore();
      broadcastCommunity();
      res.json({ ok: true, community: communityStore });
      return;
    }

    if (action === "vote_poll") {
      const post = communityStore.posts.find((p) => p.id === body.postId);
      if (!post?.poll) { res.status(404).json({ error: tSrv(lang, "পোল পাওয়া যায়নি।", "Poll not found.") }); return; }
      const userKey = actorUsername || actorId;
      post.poll.options.forEach((opt) => {
        opt.votes = (opt.votes || []).filter((u) => u !== userKey);
        if (opt.id === body.optionId) opt.votes.push(userKey);
      });
      post.updatedAt = now;
      persistCommunityStore();
      broadcastCommunity();
      res.json({ ok: true, community: communityStore });
      return;
    }

    if (action === "add_comment") {
      if (communityStore.moderation.feedFrozen && !isActorSuper) { res.status(403).json({ error: tSrv(lang, "🧊 ফিড বর্তমানে ফ্রিজ করা আছে।", "🧊 The feed is currently frozen.") }); return; }
      const muteErr = checkMute();
      if (muteErr) { res.status(403).json({ error: tSrv(lang, `🔇 আপনি মিউট আছেন: ${muteErr}`, `🔇 You are muted: ${muteErr}`) }); return; }
      const post = communityStore.posts.find((p) => p.id === body.postId);
      if (!post) { res.status(404).json({ error: tSrv(lang, "পোস্ট পাওয়া যায়নি।", "Post not found.") }); return; }
      if (post.commentsLocked && !isActorSuper) { res.status(403).json({ error: tSrv(lang, "🔒 এই পোস্টের কমেন্ট সেকশন লক করা আছে।", "🔒 Comments are locked on this post.") }); return; }
      const text = String(body.text || "").trim().slice(0, 1200);
      if (!text) { res.status(400).json({ error: tSrv(lang, "কমেন্ট লিখুন।", "Write a comment.") }); return; }
      const badErr = checkTextModeration(text, "Comment");
      if (badErr) { res.status(400).json({ error: badErr }); return; }
      post.comments = post.comments || [];
      post.comments.push({
        id: mkId(),
        authorId: actorId,
        authorName: actorName,
        authorUsername: actorUsername,
        authorRole: actorRole,
        text,
        likes: [],
        replies: [],
        createdAt: now,
        time: nowStr,
      });
      pushNotif(post.authorUsername, "comment", tSrv(lang, `${actorName} আপনার পোস্টে কমেন্ট করেছেন: "${text.slice(0, 50)}"`, `${actorName} commented on your post: "${text.slice(0, 50)}"`), post.id);
      post.updatedAt = now;
      persistCommunityStore();
      broadcastCommunity();
      if (post.authorUsername && post.authorUsername !== actorUsername) {
        void sendPushToTargets(
          { usernames: [post.authorUsername] },
          { title: "💬 পোস্টে নতুন কমেন্ট", body: `${actorName}: ${text.slice(0, 100)}`, tag: `cmt-${post.id}` }
        );
      }
      res.json({ ok: true, community: communityStore });
      return;
    }

    if (action === "add_reply") {
      if (communityStore.moderation.feedFrozen && !isActorSuper) { res.status(403).json({ error: tSrv(lang, "🧊 ফিড বর্তমানে ফ্রিজ করা আছে।", "🧊 The feed is currently frozen.") }); return; }
      const muteErr = checkMute();
      if (muteErr) { res.status(403).json({ error: tSrv(lang, `🔇 আপনি মিউট আছেন: ${muteErr}`, `🔇 You are muted: ${muteErr}`) }); return; }
      const post = communityStore.posts.find((p) => p.id === body.postId);
      const comment = post?.comments?.find((c) => c.id === body.commentId);
      if (!post || !comment) { res.status(404).json({ error: tSrv(lang, "কমেন্ট পাওয়া যায়নি।", "Comment not found.") }); return; }
      if (post.commentsLocked && !isActorSuper) { res.status(403).json({ error: tSrv(lang, "🔒 এই পোস্টের কমেন্ট সেকশন লক করা আছে।", "🔒 Comments are locked on this post.") }); return; }
      const text = String(body.text || "").trim().slice(0, 1000);
      if (!text) { res.status(400).json({ error: tSrv(lang, "রিপ্লাই লিখুন।", "Write a reply.") }); return; }
      const badErr = checkTextModeration(text, "Reply");
      if (badErr) { res.status(400).json({ error: badErr }); return; }
      comment.replies = comment.replies || [];
      comment.replies.push({
        id: mkId(),
        authorId: actorId,
        authorName: actorName,
        authorUsername: actorUsername,
        authorRole: actorRole,
        text,
        createdAt: now,
        time: nowStr,
      });
      pushNotif(comment.authorUsername, "reply", tSrv(lang, `${actorName} আপনার কমেন্টে রিপ্লাই দিয়েছেন: "${text.slice(0, 50)}"`, `${actorName} replied to your comment: "${text.slice(0, 50)}"`), post.id);
      post.updatedAt = now;
      persistCommunityStore();
      broadcastCommunity();
      if (comment.authorUsername && comment.authorUsername !== actorUsername) {
        void sendPushToTargets(
          { usernames: [comment.authorUsername] },
          { title: "↩️ আপনার কমেন্টে রিপ্লাই", body: `${actorName}: ${text.slice(0, 100)}`, tag: `rpl-${post.id}` }
        );
      }
      res.json({ ok: true, community: communityStore });
      return;
    }

    if (action === "like_comment") {
      const post = communityStore.posts.find((p) => p.id === body.postId);
      const comment = post?.comments?.find((c) => c.id === body.commentId);
      if (!post || !comment) { res.status(404).json({ error: tSrv(lang, "কমেন্ট পাওয়া যায়নি।", "Comment not found.") }); return; }
      const userKey = actorUsername || actorId;
      comment.likes = comment.likes || [];
      comment.likes = comment.likes.includes(userKey) ? comment.likes.filter((u) => u !== userKey) : [...comment.likes, userKey];
      post.updatedAt = now;
      persistCommunityStore();
      broadcastCommunity();
      res.json({ ok: true, community: communityStore });
      return;
    }

    if (action === "delete_comment") {
      const post = communityStore.posts.find((p) => p.id === body.postId);
      if (!post) { res.status(404).json({ error: tSrv(lang, "পোস্ট পাওয়া যায়নি।", "Post not found.") }); return; }
      const comment = post.comments?.find((c) => c.id === body.commentId);
      if (!comment) { res.status(404).json({ error: tSrv(lang, "কমেন্ট পাওয়া যায়নি।", "Comment not found.") }); return; }
      if (!isActorSuper && comment.authorUsername !== actorUsername) { res.status(403).json({ error: tSrv(lang, "অনুমতি নেই।", "Unauthorized.") }); return; }
      post.comments = post.comments.filter((c) => c.id !== body.commentId);
      post.updatedAt = now;
      persistCommunityStore();
      broadcastCommunity();
      res.json({ ok: true, community: communityStore });
      return;
    }

    if (action === "delete_reply") {
      const post = communityStore.posts.find((p) => p.id === body.postId);
      const comment = post?.comments?.find((c) => c.id === body.commentId);
      const reply = comment?.replies?.find((r) => r.id === body.replyId);
      if (!post || !comment || !reply) { res.status(404).json({ error: tSrv(lang, "রিপ্লাই পাওয়া যায়নি।", "Reply not found.") }); return; }
      if (!isActorSuper && reply.authorUsername !== actorUsername) { res.status(403).json({ error: tSrv(lang, "অনুমতি নেই।", "Unauthorized.") }); return; }
      comment.replies = comment.replies.filter((r) => r.id !== body.replyId);
      post.updatedAt = now;
      persistCommunityStore();
      broadcastCommunity();
      res.json({ ok: true, community: communityStore });
      return;
    }

    if (action === "send_chat") {
      if (communityStore.moderation.feedFrozen && !isActorSuper) { res.status(403).json({ error: tSrv(lang, "🧊 সুপার অ্যাডমিন বর্তমানে ফিড ও টিম চ্যাট ফ্রিজ করে রেখেছেন।", "🧊 Super Admin has temporarily frozen the feed and team chat.") }); return; }
      const muteErr = checkMute();
      if (muteErr) { res.status(403).json({ error: tSrv(lang, `🔇 আপনি মিউট আছেন: ${muteErr}`, `🔇 You are muted: ${muteErr}`) }); return; }
      const text = String(body.text || "").trim().slice(0, 2000);
      const fileData = typeof body.fileData === "string" ? body.fileData.slice(0, 900000) : "";
      const audioData = typeof body.audioData === "string" ? body.audioData.slice(0, 900000) : "";
      if (!text && !fileData && !audioData) { res.status(400).json({ error: tSrv(lang, "মেসেজ বা ভয়েস দিন।", "Enter a message or record voice.") }); return; }
      const badErr = checkTextModeration(text, "Team Chat");
      if (badErr) { res.status(400).json({ error: badErr }); return; }

      const msgObj: TeamChatMessage = {
        id: typeof body.id === "string" && body.id ? body.id : mkId(),
        sender: actorName,
        role: actorRole,
        username: actorUsername,
        authorId: actorId,
        text,
        tag: String(body.tag || "").slice(0, 30),
        replyTo: body.replyTo && typeof body.replyTo === "object" ? (body.replyTo as TeamChatMessage["replyTo"]) : null,
        pinned: false,
        reactions: {},
        fileData: fileData || undefined,
        fileName: typeof body.fileName === "string" ? body.fileName.slice(0, 120) : undefined,
        fileType: typeof body.fileType === "string" ? body.fileType.slice(0, 80) : undefined,
        audioData: audioData || undefined,
        audioMime: typeof body.audioMime === "string" ? body.audioMime.slice(0, 60) : undefined,
        audioDuration: Number(body.audioDuration) || undefined,
        time: nowStr,
        ts: now,
      };
      communityStore.chat.push(msgObj);
      communityStore.chat = communityStore.chat.slice(-150);
      persistCommunityStore();
      broadcastCommunity();
      void sendPushToTargets(
        { workspaceKeys: [workspaceKeyForClaims(claims)], superAdmins: true, excludeUsernames: [actorUsername] },
        { title: `💬 টিম চ্যাট (${actorName})`, body: (text || (audioData ? "🎙️ ভয়েস মেসেজ" : "📎 ফাইল পাঠিয়েছেন")).slice(0, 120), tag: `chat-${msgObj.id}` }
      );
      res.json({ ok: true, message: msgObj, community: communityStore });
      return;
    }

    if (action === "react_chat") {
      const m = communityStore.chat.find((x) => x.id === body.msgId);
      if (!m) { res.status(404).json({ error: tSrv(lang, "মেসেজ পাওয়া যায়নি।", "Message not found.") }); return; }
      const emoji = String(body.emoji || "👍").slice(0, 8);
      const u = actorUsername || actorId;
      m.reactions = m.reactions || {};
      const arr = Array.isArray(m.reactions[emoji]) ? m.reactions[emoji] : [];
      m.reactions[emoji] = arr.includes(u) ? arr.filter((x) => x !== u) : [...arr, u];
      if (!m.reactions[emoji].length) delete m.reactions[emoji];
      persistCommunityStore();
      broadcastCommunity();
      res.json({ ok: true, community: communityStore });
      return;
    }

    if (action === "pin_chat") {
      const m = communityStore.chat.find((x) => x.id === body.msgId);
      if (!m) { res.status(404).json({ error: tSrv(lang, "মেসেজ পাওয়া যায়নি।", "Message not found.") }); return; }
      const nextPin = !m.pinned;
      if (nextPin) communityStore.chat.forEach((x) => { x.pinned = false; });
      m.pinned = nextPin;
      persistCommunityStore();
      broadcastCommunity();
      res.json({ ok: true, community: communityStore });
      return;
    }

    if (action === "delete_chat") {
      const m = communityStore.chat.find((x) => x.id === body.msgId);
      if (!m) { res.status(404).json({ error: tSrv(lang, "মেসেজ পাওয়া যায়নি।", "Message not found.") }); return; }
      if (!isActorSuper && m.username !== actorUsername) { res.status(403).json({ error: tSrv(lang, "অনুমতি নেই।", "Unauthorized.") }); return; }
      communityStore.chat = communityStore.chat.filter((x) => x.id !== body.msgId);
      persistCommunityStore();
      broadcastCommunity();
      res.json({ ok: true, community: communityStore });
      return;
    }

    if (action === "clear_chat") {
      if (!isActorSuper) { res.status(403).json({ error: tSrv(lang, "শুধু সুপার অ্যাডমিন পারবেন।", "Only Super Admin can perform this action.") }); return; }
      communityStore.chat = [];
      persistCommunityStore();
      broadcastCommunity();
      res.json({ ok: true, community: communityStore });
      return;
    }

    if (action === "report_item") {
      communityStore.moderation.reports.unshift({
        id: mkId(),
        itemType: String(body.itemType || "post").slice(0, 30),
        postId: String(body.postId || ""),
        commentId: String(body.commentId || ""),
        msgId: String(body.msgId || ""),
        targetUsername: String(body.targetUsername || "").toLowerCase(),
        targetName: String(body.targetName || "User").slice(0, 60),
        reason: String(body.reason || tSrv(lang, "বাজে শব্দ / নিয়ম ভঙ্গ", "Profanity / Rule Violation")).slice(0, 200),
        reportedBy: `${actorName} (@${actorUsername || "user"})`,
        snippet: String(body.snippet || "").slice(0, 160),
        ts: now,
        time: nowStr,
        status: "open",
      });
      communityStore.moderation.reports = communityStore.moderation.reports.slice(0, 120);
      persistCommunityStore();
      broadcastCommunity();
      res.json({ ok: true, community: communityStore });
      return;
    }

    if (action === "warn_user") {
      if (!isActorSuper) { res.status(403).json({ error: tSrv(lang, "শুধু সুপার অ্যাডমিন সতর্ক করতে পারবেন।", "Only Super Admin can issue warnings.") }); return; }
      const targetUsername = String(body.targetUsername || "").trim().toLowerCase();
      if (!targetUsername || isSuperAdminReservedUsername(targetUsername)) { res.status(400).json({ error: tSrv(lang, "সঠিক ইউজার নির্বাচন করুন।", "Select a valid user.") }); return; }
      const reason = String(body.reason || tSrv(lang, "বাজে শব্দ বা নিয়ম ভঙ্গের জন্য সতর্কবার্তা", "Warning for inappropriate language or rule violation")).trim().slice(0, 250);
      communityStore.moderation.warnings.unshift({
        id: mkId(),
        targetUsername,
        targetName: String(body.targetName || targetUsername).slice(0, 60),
        reason,
        issuedBy: actorName,
        ts: now,
        time: nowStr,
        ack: false,
      });
      if (body.muteHours && Number(body.muteHours) > 0) {
        const hrs = Number(body.muteHours);
        communityStore.moderation.mutedUsers[targetUsername] = {
          until: hrs >= 9999 ? 0 : now + hrs * 3600000,
          reason,
          by: actorName,
        };
      }
      persistCommunityStore();
      broadcastCommunity();
      res.json({ ok: true, community: communityStore });
      return;
    }

    if (action === "ack_warning") {
      communityStore.moderation.warnings.forEach((w) => {
        if (w.targetUsername === actorUsername && (!body.warningId || w.id === body.warningId)) {
          w.ack = true;
        }
      });
      persistCommunityStore();
      broadcastCommunity();
      res.json({ ok: true, community: communityStore });
      return;
    }

    if (action === "clear_warnings") {
      if (!isActorSuper) { res.status(403).json({ error: tSrv(lang, "শুধু সুপার অ্যাডমিন পারবেন।", "Only Super Admin can perform this action.") }); return; }
      const t = String(body.targetUsername || "").trim().toLowerCase();
      communityStore.moderation.warnings = communityStore.moderation.warnings.filter((w) => w.targetUsername !== t);
      delete communityStore.moderation.mutedUsers[t];
      persistCommunityStore();
      broadcastCommunity();
      res.json({ ok: true, community: communityStore });
      return;
    }

    if (action === "mute_user") {
      if (!isActorSuper) { res.status(403).json({ error: tSrv(lang, "শুধু সুপার অ্যাডমিন পারবেন।", "Only Super Admin can perform this action.") }); return; }
      const t = String(body.targetUsername || "").trim().toLowerCase();
      if (!t || isSuperAdminReservedUsername(t)) { res.status(400).json({ error: tSrv(lang, "সঠিক ইউজার দিন।", "Enter a valid username.") }); return; }
      if (body.unmute) {
        delete communityStore.moderation.mutedUsers[t];
      } else {
        const hrs = Number(body.hours) || 24;
        communityStore.moderation.mutedUsers[t] = {
          until: hrs >= 9999 ? 0 : now + hrs * 3600000,
          reason: String(body.reason || tSrv(lang, "সুপার অ্যাডমিন কর্তৃক মিউট", "Muted by Super Admin")).slice(0, 200),
          by: actorName,
        };
      }
      persistCommunityStore();
      broadcastCommunity();
      res.json({ ok: true, community: communityStore });
      return;
    }

    if (action === "set_bad_words") {
      if (!isActorSuper) { res.status(403).json({ error: tSrv(lang, "শুধু সুপার অ্যাডমিন পারবেন।", "Only Super Admin can perform this action.") }); return; }
      const words = Array.isArray(body.words)
        ? body.words.map((w) => String(w || "").trim().toLowerCase()).filter(Boolean).slice(0, 200)
        : DEFAULT_BAD_WORDS;
      communityStore.moderation.badWords = [...new Set(words)];
      persistCommunityStore();
      broadcastCommunity();
      res.json({ ok: true, community: communityStore });
      return;
    }

    if (action === "resolve_report") {
      if (!isActorSuper) { res.status(403).json({ error: tSrv(lang, "শুধু সুপার অ্যাডমিন পারবেন।", "Only Super Admin can perform this action.") }); return; }
      const rep = communityStore.moderation.reports.find((r) => r.id === body.reportId);
      if (rep) rep.status = "resolved";
      persistCommunityStore();
      broadcastCommunity();
      res.json({ ok: true, community: communityStore });
      return;
    }

    if (action === "purge_user_content") {
      if (!isActorSuper) { res.status(403).json({ error: tSrv(lang, "শুধু সুপার অ্যাডমিন পারবেন।", "Only Super Admin can perform this action.") }); return; }
      const t = String(body.targetUsername || "").trim().toLowerCase();
      if (!t) { res.status(400).json({ error: tSrv(lang, "ইউজারনেম দিন।", "Enter username.") }); return; }
      communityStore.posts = communityStore.posts.filter((p) => p.authorUsername !== t);
      communityStore.posts.forEach((p) => {
        p.comments = (p.comments || []).filter((c) => c.authorUsername !== t);
        p.comments.forEach((c) => {
          c.replies = (c.replies || []).filter((r) => r.authorUsername !== t);
        });
      });
      communityStore.chat = communityStore.chat.filter((m) => m.username !== t);
      communityStore.dms = communityStore.dms.filter((d) => d.fromUsername !== t && d.toUsername !== t);
      persistCommunityStore();
      broadcastCommunity();
      res.json({ ok: true, community: communityStore });
      return;
    }

    if (action === "send_dm") {
      const muteErr = checkMute();
      if (muteErr) { res.status(403).json({ error: tSrv(lang, `🔇 আপনি মিউট আছেন: ${muteErr}`, `🔇 You are muted: ${muteErr}`) }); return; }
      const toUsername = String(body.toUsername || "").trim().toLowerCase();
      const toName = String(body.toName || toUsername || "User").trim().slice(0, 60);
      if (!toUsername) { res.status(400).json({ error: tSrv(lang, "প্রাপক ইউজার নির্বাচন করুন।", "Select a recipient user.") }); return; }
      const text = String(body.text || "").trim().slice(0, 2000);
      const fileData = typeof body.fileData === "string" ? body.fileData.slice(0, 900000) : "";
      const audioData = typeof body.audioData === "string" ? body.audioData.slice(0, 900000) : "";
      if (!text && !fileData && !audioData) { res.status(400).json({ error: tSrv(lang, "মেসেজ বা ভয়েস দিন।", "Enter a message or record voice.") }); return; }
      const badErr = checkTextModeration(text, "Direct Message");
      if (badErr) { res.status(400).json({ error: badErr }); return; }

      const dmObj: DirectMessage = {
        id: typeof body.id === "string" && body.id ? body.id : mkId(),
        fromUsername: actorUsername,
        fromName: actorName,
        fromRole: actorRole,
        toUsername,
        toName,
        text,
        fileData: fileData || undefined,
        fileName: typeof body.fileName === "string" ? body.fileName.slice(0, 120) : undefined,
        fileType: typeof body.fileType === "string" ? body.fileType.slice(0, 80) : undefined,
        audioData: audioData || undefined,
        audioDuration: Number(body.audioDuration) || undefined,
        read: false,
        ts: now,
        time: nowStr,
      };
      communityStore.dms.push(dmObj);
      communityStore.dms = communityStore.dms.slice(-300);
      pushNotif(toUsername, "dm", tSrv(lang, `✉️ ${actorName} আপনাকে প্রাইভেট মেসেজ পাঠিয়েছেন: "${(text || "🎙️ মিডিয়া").slice(0, 45)}"`, `✉️ ${actorName} sent you a direct message: "${(text || "🎙️ Media").slice(0, 45)}"`));
      persistCommunityStore();
      broadcastCommunity();
      if (toUsername !== actorUsername) {
        void sendPushToTargets(
          { usernames: [toUsername] },
          { title: `✉️ ${actorName} মেসেজ পাঠিয়েছেন`, body: (text || (audioData ? "🎙️ ভয়েস মেসেজ" : "📎 মিডিয়া ফাইল")).slice(0, 120), tag: `dm-${dmObj.id}` }
        );
      }
      res.json({ ok: true, dm: dmObj, community: communityStore });
      return;
    }

    if (action === "mark_dm_read") {
      const peer = String(body.peerUsername || "").trim().toLowerCase();
      communityStore.dms.forEach((d) => {
        if (d.toUsername === actorUsername && (!peer || d.fromUsername === peer)) d.read = true;
      });
      communityStore.notifications.forEach((n) => {
        if (n.toUsername === actorUsername && n.kind === "dm" && (!peer || n.fromUsername === peer)) n.read = true;
      });
      persistCommunityStore();
      broadcastCommunity();
      res.json({ ok: true, community: communityStore });
      return;
    }

    if (action === "delete_dm") {
      const d = communityStore.dms.find((x) => x.id === body.dmId);
      if (!d) { res.status(404).json({ error: tSrv(lang, "মেসেজ পাওয়া যায়নি।", "Message not found.") }); return; }
      if (!isActorSuper && d.fromUsername !== actorUsername) { res.status(403).json({ error: tSrv(lang, "অনুমতি নেই।", "Unauthorized.") }); return; }
      communityStore.dms = communityStore.dms.filter((x) => x.id !== body.dmId);
      persistCommunityStore();
      broadcastCommunity();
      res.json({ ok: true, community: communityStore });
      return;
    }

    if (action === "mark_feed_notifs_read") {
      const saUser = getSuperAdminUsername();
      communityStore.notifications.forEach((n) => {
        if (n.toUsername === actorUsername || (isActorSuper && (n.toUsername === "admin" || n.toUsername === saUser))) {
          n.read = true;
        }
      });
      persistCommunityStore();
      broadcastCommunity();
      res.json({ ok: true, community: communityStore });
      return;
    }

    if (action === "verify_user") {
      if (!isActorSuper) { res.status(403).json({ error: tSrv(lang, "শুধু সুপার অ্যাডমিন ভেরিফাইড ব্যাজ দিতে পারবেন।", "Only Super Admin can grant verified badges.") }); return; }
      const t = String(body.targetUsername || "").trim().toLowerCase();
      if (!t) { res.status(400).json({ error: tSrv(lang, "সঠিক ইউজারনেম দিন।", "Enter a valid username.") }); return; }
      const saUname = getSuperAdminUsername();
      const list = new Set(
        (communityStore.moderation.verifiedUsers || ["admin"])
          .map((u) => String(u || "").trim().toLowerCase())
          .filter(Boolean)
      );
      list.add("admin");
      list.add(saUname);
      if (typeof body.verified === "boolean") {
        if (body.verified) list.add(t);
        else if (!isSuperAdminReservedUsername(t)) list.delete(t);
      } else {
        if (list.has(t) && !isSuperAdminReservedUsername(t)) list.delete(t);
        else list.add(t);
      }
      communityStore.moderation.verifiedUsers = Array.from(list);
      persistCommunityStore();
      broadcastCommunity();
      res.json({ ok: true, verified: list.has(t), community: communityStore });
      return;
    }

    if (action === "set_community_freeze") {
      if (!isActorSuper) { res.status(403).json({ error: tSrv(lang, "শুধু সুপার অ্যাডমিন ফিড ফ্রিজ করতে পারবেন।", "Only Super Admin can freeze the feed.") }); return; }
      communityStore.moderation.feedFrozen = Boolean(body.frozen);
      persistCommunityStore();
      broadcastCommunity();
      res.json({ ok: true, feedFrozen: communityStore.moderation.feedFrozen, community: communityStore });
      return;
    }

    if (action === "send_broadcast") {
      if (!isActorSuper) { res.status(403).json({ error: tSrv(lang, "শুধু সুপার অ্যাডমিন ইনস্ট্যান্ট ব্রডকাস্ট করতে পারবেন।", "Only Super Admin can send instant broadcasts.") }); return; }
      const text = String(body.text || "").trim().slice(0, 280);
      if (!text) { res.status(400).json({ error: tSrv(lang, "ব্রডকাস্ট বার্তা লিখুন।", "Write a broadcast message.") }); return; }
      const bObj = { id: mkId(), text, by: actorName, ts: now, time: nowStr };
      communityStore.moderation.broadcasts = [bObj, ...(communityStore.moderation.broadcasts || [])].slice(0, 30);
      persistCommunityStore();
      broadcastCommunity();
      broadcastTeamEvent({ type: "super_broadcast", broadcast: bObj });
      void sendPushToTargets(
        { allUsers: true, excludeUsernames: [actorUsername] },
        { title: `📢 ${actorName} — ঘোষণা`, body: text.slice(0, 180), tag: `broadcast-${bObj.id}` }
      );
      res.json({ ok: true, broadcast: bObj, community: communityStore });
      return;
    }

    res.status(400).json({ error: "Unknown community action." });
  });

  function parseDeviceLabel(uaRaw: string): string {
    const ua = String(uaRaw || "");
    if (!ua) return "Unknown Device";
    let os = "Desktop";
    if (/android/i.test(ua)) os = "Android";
    else if (/iphone|ipad|ipod/i.test(ua)) os = "iOS";
    else if (/windows/i.test(ua)) os = "Windows";
    else if (/macintosh|mac os x/i.test(ua)) os = "macOS";
    else if (/linux/i.test(ua)) os = "Linux";
    let browser = "Browser";
    if (/edg\//i.test(ua)) browser = "Edge";
    else if (/opr\//i.test(ua)) browser = "Opera";
    else if (/chrome|crios/i.test(ua)) browser = "Chrome";
    else if (/firefox|fxios/i.test(ua)) browser = "Firefox";
    else if (/safari/i.test(ua)) browser = "Safari";
    else if (/node|curl|undici/i.test(ua)) browser = "API Client";
    return `${os} · ${browser}`;
  }

  function extractClientIp(req: http.IncomingMessage): string {
    const xff = req.headers["x-forwarded-for"];
    const first = Array.isArray(xff) ? xff[0] : String(xff || "").split(",")[0];
    const ip = (first || req.socket?.remoteAddress || "").trim().replace(/^::ffff:/, "");
    return ip || "local";
  }

  let getLiveSessionsSnapshot: () => Record<string, unknown>[] = () => [];
  let forceLogoutMatchingPeers: (opts: { clientId?: string; targetUsername?: string; excludeAdmin?: boolean; reason?: string }) => number = () => 0;

  app.get("/api/sessions", async (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: tSrv(lang, "শুধু সুপার অ্যাডমিন সেশন তালিকা দেখতে পারবেন।", "Only Super Admin can view active sessions.") });
      return;
    }
    recordActiveHttpSession(req, claims);
    const now = Date.now();
    const sessions = getLiveSessionsSnapshot();
    const rawAudit = (communityStore.moderation.loginAudit || []).slice(0, 60);
    // Warm up geolocation lookup for up to 10 distinct uncached public IPs
    const ipsToResolve = new Set<string>();
    for (const s of sessions) {
      const ip = String((s as Record<string, unknown>).ip || "");
      if (isPublicRoutableIp(ip) && !getCachedIpGeo(ip)) ipsToResolve.add(ip);
      if (ipsToResolve.size >= 10) break;
    }
    for (const a of rawAudit) {
      if (ipsToResolve.size >= 10) break;
      if (!a.location && isPublicRoutableIp(a.ip) && !getCachedIpGeo(a.ip)) ipsToResolve.add(a.ip);
    }
    if (ipsToResolve.size > 0) {
      await Promise.race([
        Promise.allSettled(Array.from(ipsToResolve).map((ip) => lookupIpGeo(ip))),
        new Promise((resolve) => setTimeout(resolve, 1800)),
      ]);
    }
    const enrichedSessions = sessions.map((s) => {
      const rec = s as Record<string, unknown>;
      const uname = String(rec.username || "").trim().toLowerCase();
      const ip = String(rec.ip || "");
      const gps = resolveFreshGpsForUser(uname);
      const cachedGeo = getCachedIpGeo(ip);
      const existingLoc = rec.location as GeoLocationInfo | undefined;
      return {
        ...rec,
        location: gps || existingLoc || cachedGeo || undefined,
      };
    });
    const loginAudit = rawAudit.map((a) => {
      const isExpiredLoc = a.location && (now - Number(a.location.updatedAt || a.ts || 0) > GEO_MAX_RETENTION_MS);
      const validLoc = !isExpiredLoc ? a.location : undefined;
      const gps = resolveFreshGpsForUser(a.username);
      const ipGeo = getCachedIpGeo(a.ip);
      return {
        ...a,
        location: validLoc || ipGeo || (gps && gps.updatedAt >= (a.ts || 0) - 60000 ? gps : undefined),
      };
    });
    const activeBlocked: Record<string, { until: number; reason: string; by: string; ts: number }> = {};
    Object.entries(communityStore.moderation.blockedIps || {}).forEach(([ip, info]) => {
      if (info && Number(info.until) > now) activeBlocked[ip] = info;
    });
    res.json({
      ok: true,
      sessions: enrichedSessions,
      loginAudit,
      failedLogins: (communityStore.moderation.failedLogins || []).slice(0, 80),
      blockedIps: activeBlocked,
      revokedUsers: communityStore.moderation.revokedUsers || {},
      mapsApiKey: String(process.env.VITE_GOOGLE_MAPS_API_KEY || "").trim(),
    });
  });

  app.post("/api/sessions/block-ip", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: tSrv(lang, "অনুমতি নেই।", "Forbidden.") });
      return;
    }
    const ip = String(req.body?.ip || "").trim().slice(0, 80);
    const action = req.body?.action === "unblock" ? "unblock" : "block";
    if (!ip) {
      res.status(400).json({ error: tSrv(lang, "সঠিক IP ঠিকানা দিন।", "Provide a valid IP address.") });
      return;
    }
    if (!communityStore.moderation.blockedIps) communityStore.moderation.blockedIps = {};
    if (action === "unblock") {
      delete communityStore.moderation.blockedIps[ip];
    } else {
      const mins = Math.max(5, Math.min(43200, Math.round(Number(req.body?.minutes) || 1440)));
      const reason = String(req.body?.reason || "Blocked by Super Admin").trim().slice(0, 120);
      communityStore.moderation.blockedIps[ip] = { until: Date.now() + mins * 60000, reason, by: claims.username, ts: Date.now() };
    }
    persistCommunityStore();
    res.json({ ok: true, blockedIps: communityStore.moderation.blockedIps });
  });

  app.post("/api/sessions/clear-failed-logins", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: tSrv(lang, "অনুমতি নেই।", "Forbidden.") });
      return;
    }
    communityStore.moderation.failedLogins = [];
    persistCommunityStore();
    res.json({ ok: true });
  });

  app.post("/api/sessions/force-logout", (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims || claims.role !== "super_admin") {
      res.status(403).json({ error: tSrv(lang, "শুধু সুপার অ্যাডমিন রিমোট সেশন লগআউট করতে পারবেন।", "Only Super Admin can force logout sessions.") });
      return;
    }
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
    const clientId = String(body.clientId || "").trim();
    const targetUsername = String(body.targetUsername || "").trim().toLowerCase();
    const excludeAdmin = Boolean(body.excludeAdmin);
    const reason = String(body.reason || tSrv(lang, "সুপার অ্যাডমিন সিকিউরিটি চেকের জন্য আপনার সেশন লগআউট করেছেন।", "Super Admin logged out your session for a security check.")).trim().slice(0, 220);

    if (!clientId && !targetUsername && !excludeAdmin) {
      res.status(400).json({ error: tSrv(lang, "সেশন বা ইউজার নির্বাচন করুন।", "Select a session or user.") });
      return;
    }
    const now = Date.now();
    if (targetUsername && targetUsername !== "admin") {
      communityStore.moderation.revokedUsers[targetUsername] = now;
      revokeUserRememberSessions({ username: targetUsername });
      httpActiveSessions.delete(targetUsername);
    }
    if (clientId && clientId.startsWith("http_")) {
      const httpUname = clientId.slice(5).toLowerCase();
      if (httpUname && httpUname !== "admin") {
        communityStore.moderation.revokedUsers[httpUname] = now;
        revokeUserRememberSessions({ username: httpUname });
        httpActiveSessions.delete(httpUname);
      }
    }
    if (excludeAdmin) {
      getLiveSessionsSnapshot().forEach((s) => {
        const u = String(s.username || "").toLowerCase();
        if (u && u !== "admin" && s.role !== "super_admin") {
          communityStore.moderation.revokedUsers[u] = now;
          httpActiveSessions.delete(u);
        }
      });
      revokeUserRememberSessions({ excludeAdmin: true });
    }
    const kicked = forceLogoutMatchingPeers({ clientId, targetUsername, excludeAdmin, reason });
    persistCommunityStore();
    broadcastLiveSessionsToAdmins(true);
    res.json({ ok: true, kicked, sessions: getLiveSessionsSnapshot() });
  });

  // Temporary HTTPS PNG download relay (fixes mobile / Android PWA blob download failures)
  const pngExportCache = new Map<string, { buf: Buffer; filename: string; expiresAt: number }>();
  const cleanupPngExportCache = () => {
    const now = Date.now();
    for (const [k, v] of pngExportCache.entries()) {
      if (v.expiresAt <= now) pngExportCache.delete(k);
    }
    while (pngExportCache.size > 80) {
      const oldest = pngExportCache.keys().next().value;
      if (!oldest) break;
      pngExportCache.delete(oldest);
    }
  };
  app.post("/api/export-png", (req, res) => {
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
    const dataUrl = typeof body.dataUrl === "string" ? body.dataUrl.trim() : "";
    const prefix = "data:image/png;base64,";
    if (!dataUrl.startsWith(prefix)) {
      res.status(400).json({ error: "Invalid PNG data URL." });
      return;
    }
    const b64 = dataUrl.slice(prefix.length);
    if (!b64 || b64.length > 7_500_000) {
      res.status(413).json({ error: "PNG payload too large." });
      return;
    }
    const buf = Buffer.from(b64, "base64");
    const isPngMagic = buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    if (!isPngMagic) {
      res.status(400).json({ error: "Invalid PNG header." });
      return;
    }
    const rawName = String(body.filename || "export.png").replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^_+|_+$/g, "");
    const safeName = (rawName.toLowerCase().endsWith(".png") ? rawName : `${rawName || "export"}.png`).slice(0, 96);
    cleanupPngExportCache();
    const token = crypto.randomBytes(18).toString("hex");
    pngExportCache.set(token, { buf, filename: safeName, expiresAt: Date.now() + 5 * 60 * 1000 });
    res.json({ ok: true, downloadUrl: `/api/export-png/${token}/${encodeURIComponent(safeName)}`, filename: safeName });
  });
  app.get("/api/export-png/:token/:filename?", (req, res) => {
    cleanupPngExportCache();
    const token = String(req.params.token || "").trim();
    const entry = pngExportCache.get(token);
    if (!entry || entry.expiresAt <= Date.now()) {
      res.status(404).send("PNG download link expired. Please export again.");
      return;
    }
    res.setHeader("Content-Type", "image/png");
    res.setHeader("Content-Disposition", `attachment; filename="${entry.filename}"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store, max-age=0");
    res.setHeader("Content-Length", String(entry.buf.length));
    res.send(entry.buf);
  });

  // ===== PRO FEATURES: 12-Lang Auto Translate, AI OCR, Multi-Currency FX, E-Sign/Client Requests, Sheets Webhook =====
  const PRO_ALLOWED_LANGS = new Map<string, string>([
    ["bn", "Bengali"],
    ["en", "English"],
    ["ar", "Arabic"],
    ["zh", "Simplified Chinese"],
    ["hi", "Hindi"],
    ["ur", "Urdu"],
    ["es", "Spanish"],
    ["fr", "French"],
    ["de", "German"],
    ["tr", "Turkish"],
    ["id", "Indonesian"],
    ["ms", "Malay"],
  ]);
  const uiTranslateCache = new Map<string, string>();
  const translateRateBuckets = new Map<string, { count: number; resetAt: number }>();

  app.post("/api/translate-batch", async (req, res) => {
    const ip = extractClientIp(req);
    const now = Date.now();
    const bucket = translateRateBuckets.get(ip);
    if (!bucket || bucket.resetAt < now) {
      translateRateBuckets.set(ip, { count: 1, resetAt: now + 60_000 });
    } else if (bucket.count >= 80) {
      res.status(429).json({ ok: false, error: "Too many translation requests. Please wait a moment." });
      return;
    } else {
      bucket.count += 1;
    }
    const targetLang = String(req.body?.targetLang || "").trim().toLowerCase();
    const targetName = PRO_ALLOWED_LANGS.get(targetLang);
    if (!targetName || targetLang === "bn" || targetLang === "en") {
      res.status(400).json({ ok: false, error: "Unsupported target language." });
      return;
    }
    const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
    const cleaned: string[] = [];
    const seen = new Set<string>();
    for (const item of rawItems) {
      const s = String(item || "").trim();
      if (!s || s.length > 180 || seen.has(s)) continue;
      seen.add(s);
      cleaned.push(s);
      if (cleaned.length >= 60) break;
    }
    if (!cleaned.length) {
      res.json({ ok: true, translations: {} });
      return;
    }
    const translations: Record<string, string> = {};
    const missing: string[] = [];
    for (const s of cleaned) {
      const cKey = `${targetLang}::${s}`;
      const hit = uiTranslateCache.get(cKey);
      if (hit) translations[s] = hit;
      else missing.push(s);
    }
    if (!missing.length) {
      res.json({ ok: true, translations, cached: true });
      return;
    }
    const ai = getAiClient();
    if (!ai) {
      res.status(503).json({ ok: false, translations, error: "AI translation service unavailable." });
      return;
    }
    const translateSys = `You are a concise SaaS UI translator. Each input item may be in English, Bengali, or mixed English+Bengali. Translate every item cleanly into natural, idiomatic ${targetName}. Never leave untranslated Bengali words unless it is a brand name. Preserve emojis, numbers, currency symbols (৳, $, €), placeholders, brand names (Meta, Google, YouTube, TikTok, bKash, Nagad, Rocket, WhatsApp, Ads), and formatting. Return ONLY a JSON object with key "items" containing an array of translated strings in the exact same order and length as input.`;
    const attempts: Array<{ model: string; waitMs: number }> = [
      { model: "gemini-helium", waitMs: 0 },
      { model: "gemini-3.5-flash-lite", waitMs: 250 },
    ];
    let lastErr: unknown = null;
    try {
      let outText = "";
      for (const step of attempts) {
        if (step.waitMs > 0) await new Promise((r) => setTimeout(r, step.waitMs));
        try {
          const interaction = await ai.interactions.create({
            model: step.model,
            system_instruction: translateSys,
            input: JSON.stringify(missing),
            response_format: {
              type: "text",
              mime_type: "application/json",
              schema: {
                type: "object",
                properties: {
                  items: { type: "array", items: { type: "string" } },
                },
                required: ["items"],
              },
            },
            generation_config: { thinking_level: "minimal" },
            store: false,
          });
          outText = interaction.output_text || "";
          lastErr = null;
          if (outText.trim()) break;
        } catch (err) {
          lastErr = err;
        }
      }
      if (!outText.trim() && lastErr) throw lastErr;
      const parsed = JSON.parse(outText || "{}") as { items?: unknown[] };
      const arr = Array.isArray(parsed.items) ? parsed.items : [];
      missing.forEach((src, i) => {
        const val = typeof arr[i] === "string" && arr[i].trim() ? arr[i].trim().slice(0, 240) : src;
        translations[src] = val;
        if (uiTranslateCache.size >= 12000) {
          const oldKey = uiTranslateCache.keys().next().value;
          if (oldKey) uiTranslateCache.delete(oldKey);
        }
        uiTranslateCache.set(`${targetLang}::${src}`, val);
      });
      res.json({ ok: true, translations });
    } catch (err) {
      res.status(500).json({ ok: false, translations, error: (err as Error)?.message || "Translation failed." });
    }
  });

  app.post("/api/ai-ocr-entry", async (req, res) => {
    const lang = reqLang(req);
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ ok: false, error: tSrv(lang, "লগইন সেশন প্রয়োজন।", "Sign in required.") });
      return;
    }
    const mode = req.body?.mode === "ad_spend" ? "ad_spend" : "payment";
    const dataUrl = typeof req.body?.imageDataUrl === "string" ? req.body.imageDataUrl.trim() : "";
    const match = dataUrl.match(/^data:(image\/(?:png|jpeg|jpg|webp));base64,(.+)$/i);
    if (!match) {
      res.status(400).json({ ok: false, error: tSrv(lang, "সঠিক PNG/JPG/WebP ছবি আপলোড করুন।", "Upload a valid PNG/JPG/WebP image.") });
      return;
    }
    const mimeType = match[1].toLowerCase() === "image/jpg" ? "image/jpeg" : match[1].toLowerCase();
    const base64Data = match[2];
    if (base64Data.length > 8_000_000) {
      res.status(413).json({ ok: false, error: tSrv(lang, "ছবির সাইজ অনেক বড় (সর্বোচ্চ ~৫ MB)।", "Image too large (max ~5 MB).") });
      return;
    }
    const ai = getAiClient();
    if (!ai) {
      res.status(503).json({ ok: false, error: tSrv(lang, "AI স্ক্যান সেবা এখন উপলব্ধ নয়।", "AI OCR service is currently unavailable.") });
      return;
    }
    try {
      const prompt = mode === "ad_spend"
        ? "Extract advertising spend metrics from this Meta/Google/YouTube/TikTok Ads Manager screenshot. Return structured JSON with campaignName, platform (Meta|Google|YouTube|TikTok), amount (numeric spend), currency (USD|BDT|EUR|etc), reach, clicks, date (YYYY-MM-DD if visible), and notes."
        : "Extract mobile banking or bank receipt details from this bKash/Nagad/Rocket/Bank screenshot. Return structured JSON with method (bKash|Nagad|Rocket|Bank|Cash), amount (numeric), currency (BDT|USD|etc), trxId (transaction ID), senderPhone, date (YYYY-MM-DD if visible), and notes.";
      const interaction = await ai.interactions.create({
        model: "gemini-helium",
        system_instruction: "You are a precise OCR extractor for agency accounting receipts and ad manager screenshots. Never invent missing fields; return empty string or 0 when unreadable.",
        input: [
          { type: "image", mime_type: mimeType, data: base64Data },
          { type: "text", text: prompt },
        ],
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: {
            type: "object",
            properties: {
              amount: { type: "number" },
              currency: { type: "string" },
              method: { type: "string" },
              trxId: { type: "string" },
              senderPhone: { type: "string" },
              campaignName: { type: "string" },
              platform: { type: "string" },
              reach: { type: "number" },
              clicks: { type: "number" },
              date: { type: "string" },
              notes: { type: "string" },
            },
            required: ["amount"],
          },
        },
        generation_config: { thinking_level: "low" },
        store: false,
      });
      const extracted = JSON.parse(interaction.output_text || "{}") as Record<string, unknown>;
      res.json({ ok: true, mode, data: extracted });
    } catch (err) {
      res.status(500).json({ ok: false, error: (err as Error)?.message || tSrv(lang, "স্ক্রিনশট পড়া যায়নি।", "Could not read screenshot.") });
    }
  });

  const DEFAULT_FX_RATES: Record<string, number> = {
    USD: 1, BDT: 122.0, EUR: 0.92, GBP: 0.79, AED: 3.67, SAR: 3.75, INR: 84.5, MYR: 4.45, CNY: 7.24,
  };
  let cachedFxPayload: { base: string; rates: Record<string, number>; updatedAt: number; source: string } = {
    base: "USD",
    rates: { ...DEFAULT_FX_RATES },
    updatedAt: 0,
    source: "fallback",
  };
  app.get("/api/fx-rates", async (_req, res) => {
    const now = Date.now();
    if (cachedFxPayload.updatedAt > 0 && now - cachedFxPayload.updatedAt < 6 * 60 * 60 * 1000) {
      res.json({ ok: true, ...cachedFxPayload });
      return;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4000);
    try {
      const r = await fetch("https://open.er-api.com/v6/latest/USD", { signal: ctrl.signal });
      if (r.ok) {
        const j = (await r.json()) as { result?: string; rates?: Record<string, number> };
        if (j?.result === "success" && j.rates) {
          const picked: Record<string, number> = { USD: 1 };
          for (const code of Object.keys(DEFAULT_FX_RATES)) {
            const v = Number(j.rates[code]);
            if (Number.isFinite(v) && v > 0) picked[code] = Number(v.toFixed(4));
          }
          cachedFxPayload = { base: "USD", rates: picked, updatedAt: now, source: "live" };
        }
      }
    } catch {
      if (!cachedFxPayload.updatedAt) cachedFxPayload.updatedAt = now;
    } finally {
      clearTimeout(timer);
    }
    res.json({ ok: true, ...cachedFxPayload });
  });

  // Persisted Client Boost/Pause Requests & E-Sign Contracts
  const PRO_STORE_FILE = path.join(DATA_DIR, ".pro-features-store.json");
  interface ProRequestRecord {
    id: string;
    ownerUsername: string;
    kind: "boost" | "pause" | "resume" | "creative" | "esign";
    clientName: string;
    clientPhone?: string;
    title: string;
    details: string;
    budgetUsd?: number;
    status: "pending" | "approved" | "signed" | "completed" | "rejected";
    esignToken?: string;
    signedByName?: string;
    signedAt?: number;
    signedIp?: string;
    createdAt: number;
    updatedAt: number;
  }
  const loadProRequests = (): ProRequestRecord[] => {
    try {
      if (fs.existsSync(PRO_STORE_FILE)) {
        const raw = JSON.parse(fs.readFileSync(PRO_STORE_FILE, "utf8")) as { requests?: ProRequestRecord[] };
        if (Array.isArray(raw?.requests)) return raw.requests;
      }
    } catch { /* ignore */ }
    return [];
  };
  let proRequests: ProRequestRecord[] = loadProRequests();
  const persistProRequests = () => {
    try {
      fs.writeFileSync(PRO_STORE_FILE, JSON.stringify({ requests: proRequests.slice(0, 400) }, null, 2));
    } catch { /* ignore */ }
  };

  app.get("/api/pro-requests", (req, res) => {
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ ok: false, error: "Unauthorized" });
      return;
    }
    const uname = String(claims.username || "").toLowerCase();
    const list = claims.role === "super_admin"
      ? proRequests
      : proRequests.filter((r) => r.ownerUsername === uname);
    res.json({ ok: true, requests: list.slice(0, 200) });
  });

  app.post("/api/pro-requests", (req, res) => {
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ ok: false, error: "Unauthorized" });
      return;
    }
    const uname = String(claims.username || "").toLowerCase();
    const rawKind = String(req.body?.kind || "boost").trim();
    const kind = (["boost", "pause", "resume", "creative", "esign"].includes(rawKind) ? rawKind : "boost") as ProRequestRecord["kind"];
    const clientName = String(req.body?.clientName || "").trim().slice(0, 90);
    const title = String(req.body?.title || "").trim().slice(0, 140);
    const details = String(req.body?.details || "").trim().slice(0, 1200);
    const clientPhone = String(req.body?.clientPhone || "").trim().slice(0, 32);
    const budgetUsd = Number(req.body?.budgetUsd || 0);
    if (!clientName || !title) {
      res.status(400).json({ ok: false, error: "Client name and title are required." });
      return;
    }
    const now = Date.now();
    const rec: ProRequestRecord = {
      id: `prq_${now.toString(36)}_${crypto.randomBytes(3).toString("hex")}`,
      ownerUsername: uname,
      kind,
      clientName,
      clientPhone,
      title,
      details,
      budgetUsd: Number.isFinite(budgetUsd) && budgetUsd > 0 ? Number(budgetUsd.toFixed(2)) : undefined,
      status: "pending",
      esignToken: kind === "esign" ? crypto.randomBytes(16).toString("hex") : undefined,
      createdAt: now,
      updatedAt: now,
    };
    proRequests.unshift(rec);
    proRequests = proRequests.slice(0, 400);
    persistProRequests();
    res.json({ ok: true, request: rec });
  });

  app.post("/api/pro-requests/:id/status", (req, res) => {
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ ok: false, error: "Unauthorized" });
      return;
    }
    const uname = String(claims.username || "").toLowerCase();
    const id = String(req.params.id || "").trim();
    const rawSt = String(req.body?.status || "").trim();
    if (!["pending", "approved", "signed", "completed", "rejected"].includes(rawSt)) {
      res.status(400).json({ ok: false, error: "Invalid status." });
      return;
    }
    const rec = proRequests.find((r) => r.id === id && (claims.role === "super_admin" || r.ownerUsername === uname));
    if (!rec) {
      res.status(404).json({ ok: false, error: "Request not found." });
      return;
    }
    rec.status = rawSt as ProRequestRecord["status"];
    rec.updatedAt = Date.now();
    persistProRequests();
    res.json({ ok: true, request: rec });
  });

  app.delete("/api/pro-requests/:id", (req, res) => {
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ ok: false, error: "Unauthorized" });
      return;
    }
    const uname = String(claims.username || "").toLowerCase();
    const id = String(req.params.id || "").trim();
    const idx = proRequests.findIndex((r) => r.id === id && (claims.role === "super_admin" || r.ownerUsername === uname));
    if (idx === -1) {
      res.status(404).json({ ok: false, error: "Not found." });
      return;
    }
    proRequests.splice(idx, 1);
    persistProRequests();
    res.json({ ok: true });
  });

  // Public Token-Scoped E-Sign Approval API
  app.get("/api/esign/:token", (req, res) => {
    const tok = String(req.params.token || "").trim();
    if (!/^[a-f0-9]{24,64}$/.test(tok)) {
      res.status(404).json({ ok: false, error: "Invalid signing link." });
      return;
    }
    const rec = proRequests.find((r) => r.esignToken === tok);
    if (!rec) {
      res.status(404).json({ ok: false, error: "Document not found." });
      return;
    }
    res.json({
      ok: true,
      doc: {
        id: rec.id,
        clientName: rec.clientName,
        title: rec.title,
        details: rec.details,
        budgetUsd: rec.budgetUsd,
        status: rec.status,
        signedByName: rec.signedByName,
        signedAt: rec.signedAt,
        createdAt: rec.createdAt,
      },
    });
  });

  app.post("/api/esign/:token/sign", (req, res) => {
    const tok = String(req.params.token || "").trim();
    if (!/^[a-f0-9]{24,64}$/.test(tok)) {
      res.status(404).json({ ok: false, error: "Invalid signing link." });
      return;
    }
    const rec = proRequests.find((r) => r.esignToken === tok);
    if (!rec) {
      res.status(404).json({ ok: false, error: "Document not found." });
      return;
    }
    const signerName = String(req.body?.signerName || "").trim().slice(0, 90);
    if (signerName.length < 2) {
      res.status(400).json({ ok: false, error: "Please enter your full name to sign." });
      return;
    }
    rec.status = "signed";
    rec.signedByName = signerName;
    rec.signedAt = Date.now();
    rec.signedIp = extractClientIp(req);
    rec.updatedAt = Date.now();
    persistProRequests();
    res.json({ ok: true, signedByName: rec.signedByName, signedAt: rec.signedAt, status: rec.status });
  });

  // SSRF-safe Google Sheets / Apps Script Webhook Auto-Sync forwarder
  app.post("/api/sheets-webhook-sync", async (req, res) => {
    const claims = extractBearer(req);
    if (!claims) {
      res.status(401).json({ ok: false, error: "Unauthorized" });
      return;
    }
    const webhookUrl = String(req.body?.webhookUrl || "").trim();
    let parsed: URL;
    try {
      parsed = new URL(webhookUrl);
    } catch {
      res.status(400).json({ ok: false, error: "Invalid webhook URL." });
      return;
    }
    const allowedHosts = new Set(["script.google.com", "script.googleusercontent.com"]);
    if (parsed.protocol !== "https:" || !allowedHosts.has(parsed.hostname.toLowerCase())) {
      res.status(400).json({ ok: false, error: "Only HTTPS Google Apps Script (script.google.com) URLs are allowed." });
      return;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try {
      const payload = req.body?.payload && typeof req.body.payload === "object" ? req.body.payload : {};
      const resp = await fetch(parsed.toString(), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: ctrl.signal,
      });
      res.json({ ok: resp.ok, status: resp.status });
    } catch (err) {
      res.status(502).json({ ok: false, error: (err as Error)?.message || "Failed to reach Google Sheets webhook." });
    } finally {
      clearTimeout(timer);
    }
  });

  const isProd = process.env.NODE_ENV === "production";
  if (!isProd) {
    const { createServer } = await import("vite");
    const vite = await createServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, "dist");
    const publicDir = path.resolve(__dirname, "public");
    const gzipCache = new Map<string, { mtimeMs: number; gz: Buffer; contentType: string }>();
    const sendGzippedIfAccepted = (req: express.Request, res: express.Response, filePath: string, contentType: string, cacheControl: string): boolean => {
      const acceptEnc = String(req.headers["accept-encoding"] || "");
      if (!acceptEnc.includes("gzip")) return false;
      try {
        const stat = fs.statSync(filePath);
        if (stat.size < 1024 || stat.size > 10 * 1024 * 1024) return false;
        let entry = gzipCache.get(filePath);
        if (!entry || entry.mtimeMs !== stat.mtimeMs) {
          if (gzipCache.size >= 40) gzipCache.clear();
          const raw = fs.readFileSync(filePath);
          entry = { mtimeMs: stat.mtimeMs, gz: zlib.gzipSync(raw, { level: 6 }), contentType };
          gzipCache.set(filePath, entry);
        }
        res.setHeader("Cache-Control", cacheControl);
        res.setHeader("Content-Type", entry.contentType);
        res.setHeader("Content-Encoding", "gzip");
        res.setHeader("Vary", "Accept-Encoding");
        res.send(entry.gz);
        return true;
      } catch {
        return false;
      }
    };
    const GZIP_EXT_TYPES: Record<string, string> = {
      ".js": "application/javascript; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".html": "text/html; charset=utf-8",
      ".svg": "image/svg+xml; charset=utf-8",
    };
    // Serve gzip-compressed static assets from dist/ and public/ only for fast loads
    app.use((req, res, next) => {
      if (req.method !== "GET" || !String(req.headers["accept-encoding"] || "").includes("gzip")) {
        next();
        return;
      }
      const reqPath = req.path || "";
      if (reqPath.includes("\0") || reqPath.includes("..") || reqPath.startsWith("/api/")) {
        next();
        return;
      }
      const ext = path.extname(reqPath).toLowerCase();
      const ct = GZIP_EXT_TYPES[ext];
      if (!ct) {
        next();
        return;
      }
      const rel = reqPath.replace(/^\/public\//, "/").replace(/^\/+/, "");
      if (!rel) {
        next();
        return;
      }
      const candidateDirs = [distDir, publicDir];
      for (const baseDir of candidateDirs) {
        if (!fs.existsSync(baseDir)) continue;
        const resolved = path.resolve(baseDir, rel);
        if (!resolved.startsWith(baseDir + path.sep)) continue;
        if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
          if (sendGzippedIfAccepted(req, res, resolved, ct, "no-store, no-cache, must-revalidate")) return;
        }
      }
      next();
    });
    const staticOpts = {
      setHeaders: (res: express.Response, filePath: string) => {
        if (/\.(html|js|css)$/i.test(filePath) || path.basename(filePath) === "sw.js") {
          res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
        }
      },
    };
    if (fs.existsSync(distDir)) app.use(express.static(distDir, staticOpts));
    if (fs.existsSync(publicDir)) {
      app.use(express.static(publicDir, staticOpts));
      app.use("/public", express.static(publicDir, staticOpts));
    }
    const ROOT_PUBLIC_ALLOWLIST = new Set(["/app.js", "/style.css", "/sw.js", "/manifest.json", "/icon.svg", "/pwa-192x192.png", "/pwa-512x512.png", "/pwa-maskable-512x512.png", "/apple-touch-icon.png", "/ads-park-video.html", "/assets/mp4-muxer.js", "/firebase-applet-config.json"]);
    app.get("*", (req, res) => {
      if (req.path.startsWith("/api/")) {
        res.status(404).json({ error: "API route not found" });
        return;
      }
      if (ROOT_PUBLIC_ALLOWLIST.has(req.path)) {
        const candidates = [path.resolve(__dirname, req.path.slice(1))];
        if (req.path === "/assets/mp4-muxer.js") candidates.push(path.resolve(__dirname, "mp4-muxer.js"));
        const hit = candidates.find(p => fs.existsSync(p));
        if (hit) {
          const ext = path.extname(hit).toLowerCase();
          if (GZIP_EXT_TYPES[ext] && sendGzippedIfAccepted(req, res, hit, GZIP_EXT_TYPES[ext], "no-store, no-cache, must-revalidate")) {
            return;
          }
          res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
          res.sendFile(hit);
          return;
        }
      }
      if (/\.(js|css|json|map|png|jpg|jpeg|webp|svg|ico|woff2?|mp4|webm|wasm)$/i.test(req.path)) {
        res.status(404).type("text/plain").send("Asset not found");
        return;
      }
      const entry = fs.existsSync(path.join(distDir, "index.html"))
        ? path.join(distDir, "index.html")
        : path.resolve(__dirname, "index.html");
      if (sendGzippedIfAccepted(req, res, entry, "text/html; charset=utf-8", "no-store, no-cache, must-revalidate")) {
        return;
      }
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
      res.sendFile(entry);
    });
  }


  const httpServer = http.createServer(app);
  const wssLiveVoice = new WebSocketServer({ noServer: true });
  const wssTeamRoom = new WebSocketServer({ noServer: true });

  httpServer.on("upgrade", (request, socket, head) => {
    const pathname = (request.url || "").split("?")[0];
    if (pathname === "/api/live-voice") {
      wssLiveVoice.handleUpgrade(request, socket, head, (ws) => {
        wssLiveVoice.emit("connection", ws, request);
      });
    } else if (pathname === "/api/team-room") {
      wssTeamRoom.handleUpgrade(request, socket, head, (ws) => {
        wssTeamRoom.emit("connection", ws, request);
      });
    } else {
      socket.destroy();
    }
  });

  interface RoomPeer {
    clientId: string;
    userId?: string;
    name: string;
    username: string;
    role: string;
    lang: AppLang;
    ip: string;
    device: string;
    connectedAt: number;
    lastSeen: number;
    loginTs: number;
    inVoice: boolean;
    muted: boolean;
    lastSpeakTs: number;
    currentTab?: string;
    location?: GeoLocationInfo;
  }
  const teamPeers = new Map<WebSocket, RoomPeer>();

  const getPublicPeerList = () =>
    Array.from(teamPeers.values()).map((p) => ({
      clientId: p.clientId,
      name: p.name,
      username: p.username,
      role: p.role,
      inVoice: p.inVoice,
      muted: p.muted,
    }));

  function enrichSessionWithAccountMeta(item: {
    clientId: string;
    userId?: string;
    name: string;
    username: string;
    role: string;
    ip: string;
    device: string;
    connectedAt: number;
    lastSeen: number;
    inVoice: boolean;
    currentTab?: string;
    connectionType: "ws" | "http";
    location?: GeoLocationInfo;
  }): Record<string, unknown> {
    const uname = String(item.username || "").trim().toLowerCase();
    const isLegacySa = item.role === "super_admin" || item.userId === "legacy-super-admin" || isSuperAdminReservedUsername(uname);
    const acc = !isLegacySa
      ? workspaceStore.accounts.find((a) => (item.userId && a.id === item.userId) || (uname && a.username.toLowerCase() === uname))
      : undefined;
    const verifiedSet = new Set((communityStore.moderation.verifiedUsers || []).map((u) => String(u).toLowerCase()));
    const loc = resolveFreshGpsForUser(uname) || item.location || getCachedIpGeo(item.ip || "");
    return {
      clientId: item.clientId,
      accountId: isLegacySa ? "legacy-super-admin" : (acc?.id || item.userId || ""),
      name: acc?.name || item.name || "User",
      username: uname,
      role: acc?.role || item.role || "user",
      ip: item.ip || "local",
      device: item.device || "Browser",
      connectedAt: item.connectedAt,
      lastSeen: item.lastSeen,
      inVoice: item.inVoice,
      currentTab: item.currentTab || "dash",
      connectionType: item.connectionType,
      isOnline: true,
      location: loc || undefined,
      plan: isLegacySa ? "Lifetime" : (acc?.plan || "Trial"),
      expiryDate: isLegacySa ? "" : (acc?.expiryDate || ""),
      subscriptionBypass: isLegacySa ? true : Boolean(acc?.subscriptionBypass),
      status: isLegacySa ? "active" : (acc?.status || "active"),
      emailVerified: isLegacySa ? Boolean(workspaceStore.superAdminMeta?.adminEmailVerified) : Boolean(acc?.emailVerified),
      phoneVerified: isLegacySa ? Boolean(workspaceStore.superAdminMeta?.adminPhoneVerified) : Boolean(acc?.phoneVerified),
      twoFactorEnabled: Boolean(acc?.twoFactor?.enabled),
      communityVerified: Boolean(uname && verifiedSet.has(uname)),
    };
  }

  getLiveSessionsSnapshot = () => {
    const now = Date.now();
    const list: Record<string, unknown>[] = [];
    const seenWsUsernames = new Set<string>();
    Array.from(teamPeers.values()).forEach((p) => {
      const uname = String(p.username || "").trim().toLowerCase();
      if (uname) seenWsUsernames.add(uname);
      const httpRec = uname ? httpActiveSessions.get(uname) : undefined;
      list.push(enrichSessionWithAccountMeta({
        clientId: p.clientId,
        userId: p.userId || httpRec?.userId || "",
        name: p.name,
        username: uname,
        role: p.role,
        ip: p.ip,
        device: p.device,
        connectedAt: p.connectedAt,
        lastSeen: Math.max(p.lastSeen, httpRec?.lastSeen || 0),
        inVoice: p.inVoice,
        currentTab: p.currentTab || httpRec?.currentTab || "dash",
        connectionType: "ws",
        location: p.location || httpRec?.location,
      }));
    });
    for (const [uname, hs] of httpActiveSessions.entries()) {
      if (now - hs.lastSeen > HTTP_SESSION_TTL_MS) {
        httpActiveSessions.delete(uname);
        continue;
      }
      if (seenWsUsernames.has(uname)) continue;
      list.push(enrichSessionWithAccountMeta({
        clientId: hs.clientId,
        userId: hs.userId,
        name: hs.name,
        username: hs.username,
        role: hs.role,
        ip: hs.ip,
        device: hs.device,
        connectedAt: hs.connectedAt,
        lastSeen: hs.lastSeen,
        inVoice: false,
        currentTab: hs.currentTab || "dash",
        connectionType: "http",
        location: hs.location,
      }));
    }
    return list;
  };

  let sessionsBroadcastTimer: ReturnType<typeof setTimeout> | null = null;
  let lastSessionsBroadcastAt = 0;
  const emitSessionsSnapshotToAdmins = () => {
    lastSessionsBroadcastAt = Date.now();
    const adminSockets: WebSocket[] = [];
    teamPeers.forEach((p, client) => {
      if (p.role === "super_admin" && client.readyState === WebSocket.OPEN) {
        adminSockets.push(client);
      }
    });
    if (!adminSockets.length) return;
    const raw = JSON.stringify({ type: "sessions_update", sessions: getLiveSessionsSnapshot() });
    adminSockets.forEach((client) => {
      try { client.send(raw); } catch { /* ignore */ }
    });
  };
  broadcastLiveSessionsToAdmins = (immediate = false) => {
    if (immediate) {
      if (sessionsBroadcastTimer) {
        clearTimeout(sessionsBroadcastTimer);
        sessionsBroadcastTimer = null;
      }
      emitSessionsSnapshotToAdmins();
      return;
    }
    const elapsed = Date.now() - lastSessionsBroadcastAt;
    if (elapsed >= 1500) {
      emitSessionsSnapshotToAdmins();
      return;
    }
    if (!sessionsBroadcastTimer) {
      sessionsBroadcastTimer = setTimeout(() => {
        sessionsBroadcastTimer = null;
        emitSessionsSnapshotToAdmins();
      }, Math.max(250, 1500 - elapsed));
    }
  };

  forceLogoutMatchingPeers = ({ clientId, targetUsername, excludeAdmin, reason }) => {
    let kicked = 0;
    teamPeers.forEach((p, ws) => {
      const matchId = Boolean(clientId && p.clientId === clientId);
      const matchUser = Boolean(targetUsername && p.username === targetUsername);
      const matchBulk = Boolean(excludeAdmin && !isSuperAdminReservedUsername(p.username) && p.role !== "super_admin");
      if ((matchId || matchUser || matchBulk) && !(excludeAdmin && p.role === "super_admin")) {
        kicked += 1;
        if (ws.readyState === WebSocket.OPEN) {
          const payload = JSON.stringify({
            type: "force_logout",
            reason: reason || tSrv(p.lang, "সুপার অ্যাডমিন আপনার সেশন বাতিল করেছেন।", "Super Admin terminated your session."),
          });
          try { ws.send(payload); } catch { /* ignore */ }
          setTimeout(() => { try { ws.close(4001, "Force Logout"); } catch { /* ignore */ } }, 150);
        }
      }
    });
    return kicked;
  };

  const broadcastTeamJson = (payload: Record<string, unknown>, exclude?: WebSocket) => {
    const raw = JSON.stringify(payload);
    wssTeamRoom.clients.forEach((client) => {
      if (client !== exclude && client.readyState === WebSocket.OPEN) {
        client.send(raw);
      }
    });
  };

  broadcastCommunity = () => {
    broadcastTeamJson({ type: "community_update", community: communityStore });
  };
  broadcastTeamEvent = (payload: Record<string, unknown>) => {
    broadcastTeamJson(payload);
  };
  broadcastTeamEventToSuperAdmins = (payload: Record<string, unknown>) => {
    const raw = JSON.stringify(payload);
    teamPeers.forEach((p, clientWs) => {
      if ((p.role === "super_admin" || isSuperAdminReservedUsername(p.username)) && clientWs.readyState === WebSocket.OPEN) {
        try { clientWs.send(raw); } catch { /* ignore */ }
      }
    });
  };

  wssTeamRoom.on("connection", (ws, request) => {
    const nowInit = Date.now();
    const ip = extractClientIp(request);
    const device = parseDeviceLabel(String(request.headers["user-agent"] || ""));
    const peer: RoomPeer = {
      clientId: `peer_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      userId: "",
      name: "User",
      username: "",
      role: "user",
      lang: "bn",
      ip,
      device,
      connectedAt: nowInit,
      lastSeen: nowInit,
      loginTs: nowInit,
      inVoice: false,
      muted: false,
      lastSpeakTs: 0,
      currentTab: "dash",
    };
    teamPeers.set(ws, peer);

    ws.send(JSON.stringify({
      type: "init",
      clientId: peer.clientId,
      peers: getPublicPeerList(),
      community: communityStore,
      version: cachedPkgVersion,
      buildHash: getAppBuildHash(),
      updateStatus: workspaceStore.liveUpdateStatus,
    }));

    ws.on("message", (raw) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      peer.lastSeen = Date.now();
      if (msg.lang !== undefined) peer.lang = normalizeAppLang(msg.lang);

      if (msg.type === "heartbeat") {
        if (typeof msg.currentTab === "string" && msg.currentTab.trim()) {
          peer.currentTab = msg.currentTab.trim().slice(0, 48);
        }
        const revTs = peer.username ? Number(communityStore.moderation.revokedUsers[peer.username] || 0) : 0;
        if (revTs > 0 && peer.loginTs <= revTs && peer.role !== "super_admin") {
          ws.send(JSON.stringify({ type: "force_logout", reason: tSrv(peer.lang, "সুপার অ্যাডমিন আপনার সেশন লগআউট করেছেন।", "Super Admin logged out your session.") }));
        }
        return;
      }

      if (msg.type === "hello") {
        const uName = String(msg.username || "").trim().toLowerCase();
        const uRole = String(msg.role || "user");
        const loginTs = Number(msg.loginTs) || Date.now();
        const revTs = uName ? Number(communityStore.moderation.revokedUsers[uName] || 0) : 0;
        if (uName && revTs > 0 && loginTs <= revTs && uRole !== "super_admin") {
          ws.send(JSON.stringify({ type: "force_logout", reason: tSrv(peer.lang, "সুপার অ্যাডমিন আপনার সেশন লগআউট করেছেন। পুনরায় লগইন করুন।", "Super Admin logged out your session. Please log in again.") }));
          setTimeout(() => { try { ws.close(4001, "Revoked"); } catch { /* ignore */ } }, 150);
          return;
        }
        const prevUser = peer.username;
        peer.userId = String(msg.userId || "").trim().slice(0, 80);
        peer.name = String(msg.name || "User").slice(0, 50);
        peer.username = uName;
        peer.role = uRole;
        peer.loginTs = loginTs;
        if (typeof msg.currentTab === "string" && msg.currentTab.trim()) {
          peer.currentTab = msg.currentTab.trim().slice(0, 48);
        }
        if (uName && uName !== prevUser) {
          const auditId = `aud_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
          const initialLoc = resolveFreshGpsForUser(uName) || getCachedIpGeo(peer.ip) || undefined;
          peer.location = initialLoc;
          communityStore.moderation.loginAudit.unshift({
            id: auditId,
            username: uName,
            name: peer.name,
            role: uRole,
            ip: peer.ip,
            device: peer.device,
            ts: Date.now(),
            time: fmtSrvTime("en"),
            location: initialLoc,
          });
          communityStore.moderation.loginAudit = communityStore.moderation.loginAudit.slice(0, 100);
          persistCommunityStore();
          if (!initialLoc && isPublicRoutableIp(peer.ip)) {
            void lookupIpGeo(peer.ip).then((geo) => {
              if (!geo) return;
              if (peer.location?.source !== "gps") peer.location = geo;
              const rec = (communityStore.moderation.loginAudit || []).find((a) => a.id === auditId);
              if (rec && rec.location?.source !== "gps") {
                rec.location = geo;
                persistCommunityStore();
              }
              broadcastLiveSessionsToAdmins(false);
            });
          }
        }
        broadcastTeamJson({ type: "peers_update", peers: getPublicPeerList() });
        if (peer.role === "super_admin" && ws.readyState === WebSocket.OPEN) {
          try { ws.send(JSON.stringify({ type: "sessions_update", sessions: getLiveSessionsSnapshot() })); } catch { /* ignore */ }
        }
        broadcastLiveSessionsToAdmins(true);
        return;
      }

      if (msg.type === "tab_change") {
        if (typeof msg.currentTab === "string" && msg.currentTab.trim()) {
          peer.currentTab = msg.currentTab.trim().slice(0, 48);
          broadcastLiveSessionsToAdmins(false);
        }
        return;
      }

      if (msg.type === "voice_join") {
        peer.name = String(msg.name || peer.name || "User").slice(0, 50);
        peer.username = String(msg.username || peer.username || "").trim().toLowerCase();
        peer.role = String(msg.role || peer.role || "user");
        peer.inVoice = true;
        peer.muted = Boolean(msg.muted);
        broadcastTeamJson({ type: "peers_update", peers: getPublicPeerList() });
        broadcastLiveSessionsToAdmins(false);
        return;
      }

      if (msg.type === "voice_leave") {
        peer.inVoice = false;
        peer.muted = false;
        broadcastTeamJson({ type: "peers_update", peers: getPublicPeerList() });
        broadcastLiveSessionsToAdmins(false);
        return;
      }

      if (msg.type === "voice_mute") {
        peer.muted = Boolean(msg.muted);
        broadcastTeamJson({ type: "peers_update", peers: getPublicPeerList() });
        return;
      }

      if (msg.type === "voice_audio" && peer.inVoice && !peer.muted && typeof msg.data === "string") {
        peer.lastSpeakTs = Date.now();
        const rawOut = JSON.stringify({
          type: "voice_audio",
          senderId: peer.clientId,
          senderName: peer.name,
          senderUsername: peer.username,
          data: msg.data,
        });
        teamPeers.forEach((otherPeer, otherWs) => {
          if (otherWs !== ws && otherPeer.inVoice && otherWs.readyState === WebSocket.OPEN) {
            otherWs.send(rawOut);
          }
        });
        return;
      }

      if (msg.type === "typing") {
        broadcastTeamJson({
          type: "typing",
          senderId: peer.clientId,
          name: peer.name,
          username: peer.username,
          isTyping: Boolean(msg.isTyping),
        }, ws);
      }
    });

    ws.on("close", () => {
      teamPeers.delete(ws);
      broadcastTeamJson({ type: "peers_update", peers: getPublicPeerList() });
      broadcastLiveSessionsToAdmins(true);
    });

    ws.on("error", () => {
      teamPeers.delete(ws);
      broadcastTeamJson({ type: "peers_update", peers: getPublicPeerList() });
      broadcastLiveSessionsToAdmins(true);
    });
  });

  wssLiveVoice.on("connection", (clientWs) => {
    let liveSession: Awaited<ReturnType<GoogleGenAI["live"]["connect"]>> | null = null;
    let sessionReady = false;
    let closedByClient = false;
    let terminalSent = false;
    let clientLang: AppLang = "bn";

    const pingTimer = setInterval(() => {
      if (clientWs.readyState === WebSocket.OPEN) {
        try { clientWs.ping(); } catch { /* ignore */ }
      }
    }, 25000);

    const sendJson = (payload: Record<string, unknown>) => {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify(payload));
      }
    };

    const closeSession = () => {
      closedByClient = true;
      sessionReady = false;
      clearInterval(pingTimer);
      if (liveSession) {
        try {
          liveSession.close();
        } catch {
          // ignore close errors
        }
        liveSession = null;
      }
    };

    clientWs.on("message", async (rawData) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(rawData.toString());
      } catch {
        return;
      }

      if (msg.type === "start") {
        if (liveSession || sessionReady) return;
        clientLang = normalizeAppLang(msg.lang);
        const liveAi = getAiBetaClient();
        if (!liveAi) {
          sendJson({
            type: "error",
            error: tSrv(
              clientLang,
              "লাইভ AI ভয়েস সার্ভিস এখন কনফিগার করা নেই (GEMINI_API_KEY বা GOOGLE_API_KEY সেট করুন)।",
              "Live AI Voice service is not configured yet (set GEMINI_API_KEY or GOOGLE_API_KEY on server)."
            ),
          });
          return;
        }

        const reqVoice = typeof msg.voiceName === "string" ? msg.voiceName.trim() : "Zephyr";
        const voiceName = ALLOWED_VOICES.has(reqVoice) ? reqVoice : "Zephyr";
        const mode = typeof msg.mode === "string" ? msg.mode.trim() : "partner";
        const agencyContext = typeof msg.agencyContext === "string" ? msg.agencyContext.trim().slice(0, 1500) : "";

        let modePrompt = clientLang === "en"
          ? "Speak naturally, warmly, and concisely in conversational English."
          : "Speak naturally, warmly, and concisely in conversational Bengali (with standard digital marketing English terms where natural, e.g., ROAS, CTR, Pixel, Meta Ads) unless the user speaks English, in which case reply in English.";
        if (mode === "bengali") {
          modePrompt = "Always respond in clear, natural spoken Bengali with short conversational sentences.";
        } else if (mode === "english") {
          modePrompt = "Always respond in clear, natural spoken English with short conversational sentences.";
        } else if (mode === "sales_coach") {
          modePrompt = clientLang === "en"
            ? "Act as an expert client communication & sales pitch coach for a digital marketing agency. Help the user practice client calls, handle pricing objections, and suggest persuasive replies in English."
            : "Act as an expert Bangladeshi client communication & sales pitch coach for a digital marketing agency. Help the user practice client calls, handle pricing objections, and suggest persuasive Bengali/English replies.";
        }

        const systemInstruction = [
          "You are a friendly, smart real-time Live Voice Assistant inside 'Ads Hisab Manager Pro' (a Meta, Google, YouTube & TikTok Ads Agency workspace).",
          modePrompt,
          "Keep spoken answers practical, crisp, and easy to listen to (usually 1-3 sentences unless asked for details).",
          agencyContext ? `Current workspace context:\n${agencyContext}` : "",
        ].filter(Boolean).join("\n\n");

        try {
          let readySent = false;
          const markReady = () => {
            if (closedByClient || readySent) return;
            readySent = true;
            sessionReady = true;
            sendJson({ type: "ready", voiceName, model: "gemini-4-live" });
          };

          const session = await liveAi.live.connect({
            model: "gemini-4-live",
            config: {
              responseModalities: [Modality.AUDIO],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName },
                },
              },
              inputAudioTranscription: {},
              outputAudioTranscription: {},
              systemInstruction,
            },
            callbacks: {
              onopen: () => {
                markReady();
              },
              onmessage: (message: LiveServerMessage) => {
                if (closedByClient) return;
                const content = message.serverContent;
                if (content?.inputTranscription?.text) {
                  sendJson({ type: "inputTranscript", text: content.inputTranscription.text });
                }
                if (content?.outputTranscription?.text) {
                  sendJson({ type: "outputTranscript", text: content.outputTranscription.text });
                }
                for (const part of content?.modelTurn?.parts ?? []) {
                  if (part.inlineData?.data) {
                    sendJson({ type: "audio", data: part.inlineData.data });
                  }
                }
                if (content?.interrupted) {
                  sendJson({ type: "interrupted" });
                }
                if (content?.turnComplete) {
                  sendJson({ type: "turnComplete" });
                }
              },
              onerror: (err: unknown) => {
                if (closedByClient || terminalSent) return;
                terminalSent = true;
                sessionReady = false;
                const errMsg = err instanceof Error ? err.message : tSrv(clientLang, "লাইভ ভয়েস স্ট্রিম ত্রুটি।", "Live voice stream error.");
                sendJson({ type: "error", error: errMsg });
              },
              onclose: () => {
                sessionReady = false;
                liveSession = null;
                if (!closedByClient && !terminalSent) {
                  terminalSent = true;
                  sendJson({ type: "closed" });
                }
              },
            },
          });

          if (closedByClient) {
            try {
              session.close();
            } catch {
              // ignore
            }
            return;
          }
          liveSession = session;
          markReady();
        } catch (err: unknown) {
          if (!terminalSent) {
            terminalSent = true;
            const errMsg = err instanceof Error ? err.message : tSrv(clientLang, "লাইভ ভয়েস সেশনে সংযোগ করা যায়নি।", "Could not connect to Live Voice session.");
            sendJson({ type: "error", error: errMsg });
          }
        }
        return;
      }

      if (msg.type === "audio" && typeof msg.data === "string" && msg.data.length > 0 && liveSession && sessionReady) {
        try {
          liveSession.sendRealtimeInput({
            audio: { data: msg.data, mimeType: "audio/pcm;rate=16000" },
          });
        } catch {
          // ignore transient send errors on closing socket
        }
        return;
      }

      if (msg.type === "text" && typeof msg.text === "string" && liveSession && sessionReady) {
        const text = msg.text.trim().slice(0, 1500);
        if (!text) return;
        try {
          liveSession.sendRealtimeInput({ text });
        } catch (err: unknown) {
          const errMsg = err instanceof Error ? err.message : tSrv(clientLang, "লাইভ সেশনে বার্তা পাঠানো যায়নি।", "Failed to send message to Live session.");
          sendJson({ type: "error", error: errMsg });
        }
        return;
      }

      if (msg.type === "stop") {
        closeSession();
        if (!terminalSent) {
          terminalSent = true;
          sendJson({ type: "closed" });
        }
      }
    });

    clientWs.on("close", closeSession);
    clientWs.on("error", closeSession);
  });

  // Render reverse-proxy WebSocket & HTTP keep-alive settings
  httpServer.keepAliveTimeout = 65000;
  httpServer.headersTimeout = 66000;
  const teamPingTimer = setInterval(() => {
    wssTeamRoom.clients.forEach((c) => {
      if (c.readyState === WebSocket.OPEN) {
        try { c.ping(); } catch { /* ignore */ }
      }
    });
  }, 25000);

  let bgMetaMonitorBusy = false;
  const runBackgroundMetaMonitor = async () => {
    if (bgMetaMonitorBusy) return;
    const subs = Array.isArray(workspaceStore.pushSubscriptions) ? workspaceStore.pushSubscriptions : [];
    const nativeDevs = Array.isArray(workspaceStore.nativePushDevices) ? workspaceStore.nativePushDevices : [];
    if (!subs.length && !nativeDevs.length) return;
    bgMetaMonitorBusy = true;
    try {
      const subWKeys = [...new Set([
        ...subs.map((s) => String(s.workspaceKey || "").trim()),
        ...nativeDevs.map((d) => String(d.workspaceKey || "").trim()),
      ].filter(Boolean))];
      if (!workspaceStore.serverMetaMonitorState) workspaceStore.serverMetaMonitorState = {};
      let stateChanged = false;
      for (const wKey of subWKeys) {
        const ws = workspaceStore.workspaces?.[wKey] as Record<string, unknown> | undefined;
        if (!ws || typeof ws !== "object") continue;
        const adAccs = Array.isArray(ws.adAccounts) ? (ws.adAccounts as Array<Record<string, unknown>>) : [];
        const metaAccs = adAccs.filter((a) => (String(a?.platform || "Meta") === "Meta") && String(a?.adId || "").trim());
        const agency = ws.agency && typeof ws.agency === "object" ? (ws.agency as Record<string, unknown>) : {};
        const token = String(agency.metaToken || process.env.META_ACCESS_TOKEN || "").trim();
        if (!metaAccs.length || !token) continue;
        const prevState = workspaceStore.serverMetaMonitorState[wKey] || {};
        const hadBaseline = Boolean(prevState.checkedAt);
        const prevRej = new Set<string>(Array.isArray(prevState.rejectedIds) ? prevState.rejectedIds : []);
        const prevComp = new Set<string>(Array.isArray(prevState.completedIds) ? prevState.completedIds : []);
        const nextRej = new Set<string>();
        const nextComp = new Set<string>();
        const newlyRejNames: string[] = [];
        const newlyCompNames: string[] = [];
        const nowMs = Date.now();
        for (const acc of metaAccs.slice(0, 6)) {
          const rawId = String(acc.adId || "").trim().replace(/[^a-zA-Z0-9_]/g, "");
          if (!rawId) continue;
          const adAccountId = rawId.startsWith("act_") ? rawId : `act_${rawId}`;
          try {
            const cUrl = new URL(`https://graph.facebook.com/v21.0/${encodeURIComponent(adAccountId)}/campaigns`);
            cUrl.searchParams.set("fields", "id,name,status,effective_status,stop_time");
            cUrl.searchParams.set("limit", "100");
            cUrl.searchParams.set("access_token", token);
            const aUrl = new URL(`https://graph.facebook.com/v21.0/${encodeURIComponent(adAccountId)}/ads`);
            aUrl.searchParams.set("fields", "campaign_id,effective_status");
            aUrl.searchParams.set("limit", "200");
            aUrl.searchParams.set("access_token", token);
            const [cRes, aRes] = await Promise.all([
              fetch(cUrl.toString()).then((r) => r.ok ? r.json() : null).catch(() => null),
              fetch(aUrl.toString()).then((r) => r.ok ? r.json() : null).catch(() => null),
            ]);
            const camps = Array.isArray(cRes?.data) ? (cRes.data as Array<Record<string, unknown>>) : [];
            const ads = Array.isArray(aRes?.data) ? (aRes.data as Array<Record<string, unknown>>) : [];
            const adMap = new Map<string, { act: number; dis: number }>();
            ads.forEach((ad) => {
              const cid = String(ad.campaign_id || "").trim();
              if (!cid) return;
              const st = String(ad.effective_status || "").toUpperCase();
              const h = adMap.get(cid) || { act: 0, dis: 0 };
              if (st === "ACTIVE") h.act++;
              else if (st === "DISAPPROVED" || st === "WITH_ISSUES") h.dis++;
              adMap.set(cid, h);
            });
            camps.forEach((c) => {
              const cid = String(c.id || "").trim();
              if (!cid) return;
              const cname = String(c.name || "Meta Campaign").trim();
              const eff = String(c.effective_status || c.status || "").toUpperCase();
              const rawSt = String(c.status || "").toUpperCase();
              const stopMs = c.stop_time ? Date.parse(String(c.stop_time)) : NaN;
              const isComp = ["ARCHIVED", "DELETED", "COMPLETED"].includes(eff) || ["ARCHIVED", "DELETED", "COMPLETED"].includes(rawSt) || (Number.isFinite(stopMs) && stopMs > 0 && stopMs <= nowMs);
              const adH = adMap.get(cid);
              const isRej = !isComp && (eff === "DISAPPROVED" || eff === "WITH_ISSUES" || Boolean(adH && adH.dis > 0 && adH.act === 0));
              if (isComp) {
                nextComp.add(cid);
                if (hadBaseline && !prevComp.has(cid)) newlyCompNames.push(cname);
              } else if (isRej) {
                nextRej.add(cid);
                if (!prevRej.has(cid)) newlyRejNames.push(cname);
              }
            });
          } catch {
            // ignore transient Meta fetch failures in background
          }
        }
        workspaceStore.serverMetaMonitorState[wKey] = {
          rejectedIds: [...nextRej].slice(0, 200),
          completedIds: [...nextComp].slice(0, 300),
          checkedAt: nowMs,
        };
        stateChanged = true;
        if (newlyRejNames.length > 0) {
          void sendPushToTargets(
            { workspaceKeys: [wKey] },
            {
              title: `🚫 Meta অ্যাড Rejected হয়েছে (${newlyRejNames.length}টি)`,
              body: `${newlyRejNames.slice(0, 2).join(", ")}${newlyRejNames.length > 2 ? ` +${newlyRejNames.length - 2}` : ""} — পজ অবস্থায় আছে।`,
              tag: `meta-rej-${wKey}-${newlyRejNames.length}`,
            }
          );
        }
        if (newlyCompNames.length > 0) {
          void sendPushToTargets(
            { workspaceKeys: [wKey] },
            {
              title: `✅ Meta ক্যাম্পেইন সম্পন্ন (${newlyCompNames.length}টি)`,
              body: `${newlyCompNames.slice(0, 2).join(", ")}${newlyCompNames.length > 2 ? ` +${newlyCompNames.length - 2}` : ""}`,
              tag: `meta-done-${wKey}-${newlyCompNames.length}`,
            }
          );
        }
      }
      if (stateChanged) persistWorkspaceStore();
    } finally {
      bgMetaMonitorBusy = false;
    }
  };
  const bgMetaMonitorTimer = setInterval(() => { void runBackgroundMetaMonitor(); }, 180000);

  const flushStoresSync = () => {
    clearInterval(teamPingTimer);
    clearInterval(bgMetaMonitorTimer);
    if (saveCommunityTimer) {
      clearTimeout(saveCommunityTimer);
      saveCommunityTimer = null;
    }
    if (saveWorkspaceTimer) {
      clearTimeout(saveWorkspaceTimer);
      saveWorkspaceTimer = null;
    }
    try { fs.writeFileSync(COMMUNITY_FILE, JSON.stringify(communityStore), "utf8"); } catch { /* ignore */ }
    try { fs.writeFileSync(WORKSPACE_FILE, JSON.stringify(workspaceStore), "utf8"); } catch { /* ignore */ }
  };
  let shuttingDown = false;
  const handleGracefulShutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    flushStoresSync();
    await flushCloudStoreBackupBestEffort();
    process.exit(0);
  };
  process.once("SIGTERM", () => { void handleGracefulShutdown(); });
  process.once("SIGINT", () => { void handleGracefulShutdown(); });

  const PORT = Number(process.env.PORT) || 3000;
  httpServer.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();

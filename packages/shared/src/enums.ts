export enum ApplicationStatus {
  DISCOVERED = 'DISCOVERED',
  MATCHED = 'MATCHED',
  SAVED = 'SAVED',
  PENDING = 'PENDING',
  IN_PROGRESS = 'IN_PROGRESS',
  SUBMITTED = 'SUBMITTED',
  FAILED = 'FAILED',
  NEEDS_MANUAL_ACTION = 'NEEDS_MANUAL_ACTION',
  INTERVIEW = 'INTERVIEW',
  REJECTED = 'REJECTED',
  OFFER = 'OFFER',
}

export enum AutomationMode {
  SEARCH_ONLY = 'SEARCH_ONLY',
  FILL_ONLY = 'FILL_ONLY',
  REVIEW_BEFORE_SUBMIT = 'REVIEW_BEFORE_SUBMIT',
  AUTO_SUBMIT = 'AUTO_SUBMIT',
}

export enum JobSourcePlatform {
  SMARTRECRUITERS = 'SMARTRECRUITERS',
  WORKABLE = 'WORKABLE',
  REMOTIVE = 'REMOTIVE',
  ARBEITNOW = 'ARBEITNOW',
  ADZUNA_IN = 'ADZUNA_IN',
  MANUAL_IMPORT = 'MANUAL_IMPORT',
  GREENHOUSE = 'GREENHOUSE',
  LEVER = 'LEVER',
  ASHBY = 'ASHBY',
  PUBLIC_FEED = 'PUBLIC_FEED',
}

export enum WorkMode {
  REMOTE = 'REMOTE',
  HYBRID = 'HYBRID',
  ONSITE = 'ONSITE',
}

export enum EmploymentType {
  FULL_TIME = 'FULL_TIME',
  PART_TIME = 'PART_TIME',
  CONTRACT = 'CONTRACT',
  INTERNSHIP = 'INTERNSHIP',
  FREELANCE = 'FREELANCE',
}

export enum PlanTier {
  FREE = 'FREE',
  PRO = 'PRO',
  ENTERPRISE = 'ENTERPRISE',
}

export type HealthOverallStatus = 'ok' | 'degraded' | 'down';
export type DependencyStatus = 'up' | 'down' | 'unconfigured';

export enum UserRole {
  USER = 'USER',
  ADMIN = 'ADMIN',
}

export enum AccountStatus {
  ACTIVE = 'ACTIVE',
  SUSPENDED = 'SUSPENDED',
}
export enum RemotePreference {
  REMOTE = 'REMOTE',
  HYBRID = 'HYBRID',
  ONSITE = 'ONSITE',
  ANY = 'ANY',
}
export enum ExperienceLevel {
  ENTRY = 'ENTRY',
  MID = 'MID',
  SENIOR = 'SENIOR',
  LEAD = 'LEAD',
  EXECUTIVE = 'EXECUTIVE',
}
export enum SubmissionMode {
  SEARCH_ONLY = 'SEARCH_ONLY',
  FILL_ONLY = 'FILL_ONLY',
  REVIEW_BEFORE_SUBMIT = 'REVIEW_BEFORE_SUBMIT',
  AUTO_SUBMIT = 'AUTO_SUBMIT',
}
export enum AutomationState {
  ACTIVE = 'ACTIVE',
  PAUSED = 'PAUSED',
  STOPPED = 'STOPPED',
}
export enum JobSourceType {
  SMARTRECRUITERS = 'SMARTRECRUITERS',
  WORKABLE = 'WORKABLE',
  REMOTIVE = 'REMOTIVE',
  ARBEITNOW = 'ARBEITNOW',
  ADZUNA_IN = 'ADZUNA_IN',
  MANUAL_IMPORT = 'MANUAL_IMPORT',
  GREENHOUSE = 'GREENHOUSE',
  LEVER = 'LEVER',
  ASHBY = 'ASHBY',
  CAREER_PAGE = 'CAREER_PAGE',
  PUBLIC_FEED = 'PUBLIC_FEED',
  OTHER = 'OTHER',
}
export enum SearchSchedule {
  EVERY_6_HOURS = 'EVERY_6_HOURS',
  EVERY_12_HOURS = 'EVERY_12_HOURS',
  DAILY = 'DAILY',
  MANUAL = 'MANUAL',
}

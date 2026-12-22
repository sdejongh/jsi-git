/**
 * What the screens of the hosting platforms share: the account that serves a repository, what to do when
 * a platform refuses, text written by others, comments, labels, checks.
 */
export { AccountDialog, LinkHostDialog, TokenDialog } from "./AccountDialog";
export { AccountSelect, addressOf, type Protocol, ProtocolField, useProtocol } from "./AccountSelect";
export { activePolling, Checks, CiIcon, isActive, useCommitStatus } from "./Ci";
export {
  CommentCard,
  Composer,
  MarkdownInput,
  Person,
  timeOf,
  useDraft,
  When,
} from "./Comments";
export { HostedPicker, RefreshButton, useSettled } from "./Header";
export {
  choicesOf,
  type Hosted,
  type Hosting,
  keyOfHosted,
  useChooseHosted,
  useHosted,
  useHosting,
} from "./hosted";
export { Markdown, webAddress } from "./Markdown";
export { LabelChip, LabelPicker, LabelsAndAssignees, PeoplePicker, Property } from "./People";
export { ForgeProblem, StaleNotice, WithHosting } from "./Problem";
export {
  hostOf,
  numberOf,
  permissionsOf,
  platformNames,
  platforms,
  publicServers,
  toAddress,
  tokenPage,
  useWords,
  type Words,
  wordsOf,
} from "./platforms";
export { browse, reportWarnings, runOnPlatform } from "./run";

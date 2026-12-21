// The time clock (build step 6; docs/plans/time-clock.md). Part 1: the reception phone, PINs and clocking. Part 2
// (time-clock-part2.md): the own phone, live statuses, the live reads and the minute job. Part 3: corrections.
export { CLOCK_ACTIONS, OWN_ACTIONS, clock, clockOwn, deviceNotRegistered, identify, matchShift, openSession } from './clock.service';
export type { ClockAction, ClockInput, ClockResult, ClockState, KioskContext, KioskPerson, OwnAction, PlannedShift } from './clock.service';
export { colleaguesOf, liveBoardOf, myTime } from './live.service';
export type {
  BoardRow,
  BoardState,
  ColleaguesView,
  LiveBoardView,
  LiveGroup,
  LiveRow,
  LiveStatus,
  MyHomeOffice,
  MySession,
  MyShift,
  MyTimeView,
  UpcomingShift,
} from './live.service';
export {
  NOTE_MAX,
  STATUS_KINDS,
  VISIBILITIES,
  endStatus,
  endStatusFor,
  kioskStatusLabels,
  setStatus,
  setStatusAtKiosk,
  setStatusFor,
} from './presence.service';
export type {
  KioskStatusInput,
  KioskStatusLabel,
  StatusForInput,
  StatusInput,
  StatusKind,
  StatusView,
  Visibility,
} from './presence.service';
export { runTimeTick } from './tick';
export {
  DISPLAY_LOCALES,
  kioskContextOf,
  kioskDeviceForKey,
  kioskSetupOf,
  listKioskDevices,
  registerKioskDevice,
  revokeKioskDevice,
  updateKioskDevice,
} from './devices.service';
export type { DeviceInput, KioskDeviceSession, KioskDeviceView, KioskSetupHotel } from './devices.service';
export { assignPin, listPinStates, pinCardOf, pinStateOf } from './pins.service';
export type { PinCard, PinList, PinPerson, PinState } from './pins.service';
export { assertTimeClockOn, hasActivePin, revokePinOf, timeClockOn } from './shared';
// Part 3 (time-clock-part3.md): corrections of time records.
export {
  CORRECTION_CAUSES,
  CORRECTION_TARGETS,
  DECISION_OUTCOMES,
  completeCorrection,
  decideCorrection,
  editRecord,
  requestCorrection,
  withdrawCorrection,
} from './corrections.service';
export type {
  CompleteInput,
  CorrectionInput,
  CorrectionView,
  DecisionInput,
  DecisionOutcome,
  DecisionResult,
  EditRecordInput,
  EditResult,
  RecordChanges,
  RequestTarget,
} from './corrections.service';
// Part 3, slice 3b: the months of records and who reads a correction.
export { monthSpan, myRecords, recordDay, recordsCsv, recordsOf } from './timesheet.service';
export type {
  DayMark,
  DayCorrection,
  DayPause,
  DayRow,
  DayStatus,
  DayVersion,
  HotelRecordsView,
  MonthFigures,
  MyRecordsView,
  RecordDayView,
  RecordsFilter,
} from './timesheet.service';
export { correctionDetail, correctionsOf, departmentCorrections } from './queues.service';
export type {
  CorrectionDetail,
  CorrectionRow,
  DepartmentQueueView,
  QueueFilter,
  QueueState,
  QueueTiles,
  QueueView,
} from './queues.service';
// Part 4 (time-clock-part4.md): holidays.
export { easterSunday, hasHolidayRules, statutoryHolidays, statutoryHolidaysBetween } from './holidays';
export type { StatutoryHoliday, StatutoryHolidayKey } from './holidays';
export { addHotelHoliday, holidaysIn, hotelHolidays, rosterHolidays, switchHotelHoliday, updateHotelHoliday } from './holidays.service';
export type { HolidayInCalendar, HolidayInput, HolidayYear, HotelHoliday } from './holidays.service';
export { hotelTimeSettings, setHomeOffice, setHotelDeadline, timeStandards } from './time-settings.service';
export type {
  Deadline,
  DeadlineCard,
  HomeOfficeLine,
  HotelTimeSettings,
  ModelInUse,
  StandardSetting,
  TimeStandards,
} from './time-settings.service';
export { offlineListFor } from './offline.service';
export type { OfflineList, OfflinePerson } from './offline.service';
export { SYNC_MAX_EVENTS, syncOffline } from './sync.service';
export type { SyncEventInput, SyncEventOutcome, SyncInput, SyncResult } from './sync.service';
export { reviewSyncBatch, syncBatchesToReview } from './sync-review.service';
export type { SyncBatchPress, SyncBatchView, SyncBatchesView } from './sync-review.service';

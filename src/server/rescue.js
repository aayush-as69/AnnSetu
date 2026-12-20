// Rescue orchestration service: donation lifecycle, atomic inventory reservation, volunteer
// assignment, verified handovers, recovery and expiry. All inventory moves use row locks plus
// conditional UPDATEs inside a transaction so concurrent requests cannot double-allocate.
// The code lives in ./lifecycle, one file per stage; this module is the public entry point.
export { createDonation, getDonationRow, submitDonation, updateDonationInfo } from "./lifecycle/donations";
export { previewMatching, receiptNumber, runMatching } from "./lifecycle/matching";
export { autoAssignVolunteer, claimAsVolunteer, volunteerCancel } from "./lifecycle/assignment";
export {
  arriveAtDestination,
  confirmDelivery,
  confirmPickup,
  getCode,
  recipientDecision,
  releaseAllocation,
  reportDelay,
  startTransit,
} from "./lifecycle/handover";
export {
  assertDonationParty,
  cancelDonation,
  openDispute,
  raiseSafetyException,
  resolveDispute,
  safetyReview,
} from "./lifecycle/disputes";
export { updateDonorProfile, updateNgoProfile, updateVolunteerProfile, verifyEntity } from "./lifecycle/profiles";
export { sweep } from "./lifecycle/sweep";

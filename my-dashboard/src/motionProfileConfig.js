// Approved time-based motion profile (peak target: 10 m/s).
// Edit these breakpoints to match the team's approved acceleration, cruise, braking, and stop targets.
export const APPROVED_PROFILE = [
  { elapsed_s: 0, target_speed_mps: 0.0, phase: "ACCEL" },
  { elapsed_s: 5, target_speed_mps: 10.0, phase: "CRUISE" },
  { elapsed_s: 15, target_speed_mps: 10.0, phase: "BRAKING" },
  { elapsed_s: 20, target_speed_mps: 0.0, phase: "STOP" },
  { elapsed_s: 22, target_speed_mps: 0.0, phase: "STOP" },
];

// Set to a positive number (e.g. 0.5) if the team defines an allowed deviation in m/s.
// Leave as null to omit the tolerance band and pass/fail verdict.
export const TOLERANCE_MPS = null;

export const PROFILE_DURATION_S =
  APPROVED_PROFILE[APPROVED_PROFILE.length - 1].elapsed_s;

export const PROFILE_MAX_SPEED_MPS = Math.max(
  10,
  ...APPROVED_PROFILE.map((p) => p.target_speed_mps)
);

export function getProfileAt(elapsedS) {
  if (elapsedS <= APPROVED_PROFILE[0].elapsed_s) {
    return {
      target_speed_mps: APPROVED_PROFILE[0].target_speed_mps,
      phase: APPROVED_PROFILE[0].phase,
    };
  }

  for (let i = 0; i < APPROVED_PROFILE.length - 1; i++) {
    const a = APPROVED_PROFILE[i];
    const b = APPROVED_PROFILE[i + 1];
    if (elapsedS <= b.elapsed_s) {
      const span = b.elapsed_s - a.elapsed_s;
      const ratio = span > 0 ? (elapsedS - a.elapsed_s) / span : 1;
      const target = a.target_speed_mps + ratio * (b.target_speed_mps - a.target_speed_mps);
      return {
        target_speed_mps: +target.toFixed(3),
        phase: a.phase,
      };
    }
  }

  const last = APPROVED_PROFILE[APPROVED_PROFILE.length - 1];
  return {
    target_speed_mps: last.target_speed_mps,
    phase: last.phase,
  };
}
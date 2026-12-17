import { levelAdvice, smoothTilt, screenTiltFromGravity, tiltFromGravity } from '../level';

const deg = (d: number) => (d * Math.PI) / 180;

describe('tiltFromGravity', () => {
  it('reads an upright phone as level', () => {
    expect(tiltFromGravity(0, 1, 0)).toEqual({ rollDeg: 0, pitchDeg: 0 });
    expect(tiltFromGravity(0, -1, 0).rollDeg).toBeCloseTo(0);
  });

  it('measures sideways tilt with its direction', () => {
    expect(tiltFromGravity(Math.sin(deg(5)), Math.cos(deg(5)), 0).rollDeg).toBeCloseTo(5);
    expect(tiltFromGravity(-Math.sin(deg(5)), -Math.cos(deg(5)), 0).rollDeg).toBeCloseTo(-5);
  });

  it('measures the camera aiming up or down either way', () => {
    expect(tiltFromGravity(0, Math.cos(deg(12)), Math.sin(deg(12))).pitchDeg).toBeCloseTo(12);
    expect(tiltFromGravity(0, Math.cos(deg(12)), -Math.sin(deg(12))).pitchDeg).toBeCloseTo(12);
  });
});

describe('levelAdvice', () => {
  it('is quiet when level', () => {
    expect(levelAdvice({ rollDeg: 1.5, pitchDeg: 5 })).toBeNull();
  });

  it('asks to straighten a tilted phone first', () => {
    expect(levelAdvice({ rollDeg: -4.4, pitchDeg: 20 })).toMatch(/^Tilted 4° sideways/);
  });

  it('flags a camera aimed up or down', () => {
    expect(levelAdvice({ rollDeg: 0, pitchDeg: 15 })).toMatch(/^Aimed 15° off level/);
  });

  it('ignores a phone being carried around', () => {
    expect(levelAdvice({ rollDeg: 50, pitchDeg: 0 })).toBeNull();
    expect(levelAdvice({ rollDeg: 0, pitchDeg: 85 })).toBeNull();
    // Flat on a table, whichever way round.
    expect(levelAdvice({ rollDeg: 88, pitchDeg: 80 })).toBeNull();
  });

  it('asks for an upright mount when the phone is on its side', () => {
    expect(levelAdvice({ rollDeg: 88, pitchDeg: 3 })).toBe('Mount the phone upright');
    expect(levelAdvice({ rollDeg: -90, pitchDeg: 0 })).toBe('Mount the phone upright');
    expect(levelAdvice({ rollDeg: 62, pitchDeg: 10 })).toBe('Mount the phone upright');
  });
});

describe('a tablet on its side', () => {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  /** Gravity for a landscape mount (along device x, sign = which side is down) leaning [deg] in the screen. */
  const landscapeGravity = (side: 1 | -1, deg: number): [number, number, number] => [
    side * Math.cos(rad(deg)),
    Math.sin(rad(deg)),
    0.05,
  ];

  it('reads a level landscape mount as level in the screen frame', () => {
    expect(screenTiltFromGravity(...landscapeGravity(1, 0), true).rollDeg).toBeCloseTo(0);
    expect(screenTiltFromGravity(...landscapeGravity(-1, 0), true).rollDeg).toBeCloseTo(0);
  });

  it('keeps which way a landscape mount leans', () => {
    expect(screenTiltFromGravity(...landscapeGravity(1, 5), true).rollDeg).toBeCloseTo(5);
    expect(screenTiltFromGravity(...landscapeGravity(1, -5), true).rollDeg).toBeCloseTo(-5);
    // The other landscape: the device's y axis points the other way across the screen.
    expect(screenTiltFromGravity(...landscapeGravity(-1, 5), true).rollDeg).toBeCloseTo(-5);
    expect(screenTiltFromGravity(...landscapeGravity(-1, -5), true).rollDeg).toBeCloseTo(5);
  });

  it('leaves portrait screens in the device frame', () => {
    expect(screenTiltFromGravity(0.1, 1, 0.05, false)).toEqual(tiltFromGravity(0.1, 1, 0.05));
  });

  it('advises on the screen-frame tilt and never asks for an upright mount', () => {
    expect(levelAdvice(screenTiltFromGravity(...landscapeGravity(1, 0), true), true)).toBeNull();
    expect(levelAdvice(screenTiltFromGravity(...landscapeGravity(1, 4), true), true)).toBe('Tilted 4° sideways: straighten the tablet');
    // Held portrait while the screen says landscape (rotation lock): say nothing rather than the wrong thing.
    expect(levelAdvice(screenTiltFromGravity(0, 1, 0.05, true), true)).toBeNull();
  });
});

describe('smoothTilt', () => {
  it('moves part of the way to the new reading', () => {
    expect(smoothTilt({ rollDeg: 0, pitchDeg: 0 }, { rollDeg: 10, pitchDeg: 5 }, 0.5)).toEqual({ rollDeg: 5, pitchDeg: 2.5 });
    expect(smoothTilt(null, { rollDeg: 3, pitchDeg: 1 })).toEqual({ rollDeg: 3, pitchDeg: 1 });
  });
});

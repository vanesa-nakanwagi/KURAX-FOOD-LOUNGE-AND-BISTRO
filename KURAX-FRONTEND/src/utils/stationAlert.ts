export type StationAlertStation = 'kitchen' | 'bar' | 'barista' | 'shisha' | 'mixer';

type StationAlertOptions = {
  ticketId: string | number;
  station: StationAlertStation;
  title: string;
  body: string;
};

type BangOptions = {
  repeat?: number;
  gain?: number;
};

let audioContext: AudioContext | null = null;
const notifiedTickets = new Set<string>();

function getAudioContext() {
  if (typeof window === 'undefined' || !window.AudioContext) return null;
  if (!audioContext || audioContext.state === 'closed') {
    try {
      audioContext = new window.AudioContext();
    } catch (error) {
      console.error('Could not create station alert audio:', error);
      return null;
    }
  }
  return audioContext;
}

export async function unlockStationAudio() {
  const context = getAudioContext();
  if (!context) return false;

  try {
    if (context.state !== 'running') await context.resume();
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    gain.gain.setValueAtTime(0, context.currentTime);
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start();
    oscillator.stop(context.currentTime + 0.01);
    return context.state === 'running';
  } catch (error) {
    console.error('Could not unlock station alert audio:', error);
    return false;
  }
}

function scheduleBang(context: AudioContext, startAt: number, gain: number) {
  const compressor = context.createDynamicsCompressor();
  compressor.threshold.setValueAtTime(-12, startAt);
  compressor.knee.setValueAtTime(3, startAt);
  compressor.ratio.setValueAtTime(12, startAt);
  compressor.attack.setValueAtTime(0.003, startAt);
  compressor.release.setValueAtTime(0.18, startAt);
  compressor.connect(context.destination);

  const output = context.createGain();
  output.gain.setValueAtTime(Math.min(3, gain * 1.6), startAt);
  output.connect(compressor);

  const impact = context.createGain();
  impact.gain.setValueAtTime(gain, startAt);
  impact.gain.setValueAtTime(gain, startAt + 1.4);
  impact.gain.exponentialRampToValueAtTime(0.001, startAt + 1.55);
  impact.connect(output);

  const body = context.createOscillator();
  const bodyGain = context.createGain();
  body.type = 'sawtooth';
  body.frequency.setValueAtTime(145, startAt);
  body.frequency.exponentialRampToValueAtTime(48, startAt + 0.2);
  bodyGain.gain.setValueAtTime(1.2, startAt);
  bodyGain.gain.exponentialRampToValueAtTime(0.001, startAt + 0.3);
  body.connect(bodyGain);
  bodyGain.connect(impact);
  body.start(startAt);
  body.stop(startAt + 0.32);

  const ringPartials = [
    { frequency: 517, level: 0.5, decay: 0.9 },
    { frequency: 863, level: 0.32, decay: 1.2 },
    { frequency: 1379, level: 0.18, decay: 1.45 },
  ];
  ringPartials.forEach(({ frequency, level, decay }) => {
    const oscillator = context.createOscillator();
    const partialGain = context.createGain();
    oscillator.type = 'sine';
    oscillator.frequency.setValueAtTime(frequency, startAt);
    partialGain.gain.setValueAtTime(level, startAt);
    partialGain.gain.exponentialRampToValueAtTime(0.001, startAt + decay);
    oscillator.connect(partialGain);
    partialGain.connect(impact);
    oscillator.start(startAt);
    oscillator.stop(startAt + decay + 0.02);
  });

  const noiseLength = Math.floor(context.sampleRate * 0.12);
  const noiseBuffer = context.createBuffer(1, noiseLength, context.sampleRate);
  const noiseData = noiseBuffer.getChannelData(0);
  for (let index = 0; index < noiseLength; index += 1) {
    noiseData[index] = Math.random() * 2 - 1;
  }
  const noise = context.createBufferSource();
  const filter = context.createBiquadFilter();
  const noiseGain = context.createGain();
  noise.buffer = noiseBuffer;
  filter.type = 'bandpass';
  filter.frequency.setValueAtTime(1450, startAt);
  filter.Q.setValueAtTime(0.7, startAt);
  noiseGain.gain.setValueAtTime(0.8, startAt);
  noiseGain.gain.exponentialRampToValueAtTime(0.001, startAt + 0.11);
  noise.connect(filter);
  filter.connect(noiseGain);
  noiseGain.connect(impact);
  noise.start(startAt);
  noise.stop(startAt + 0.13);
}

// Keep this as the single sound backend so synthesis can later be replaced by a WAV.
export function playSynthBang({ repeat = 1, gain = 1.7 }: BangOptions = {}) {
  const context = getAudioContext();
  if (!context) return false;

  const count = Math.max(1, Math.min(5, Math.floor(repeat)));
  const boostedGain = Math.max(0.1, Math.min(2.5, gain));
  const schedule = () => {
    const startAt = context.currentTime + 0.015;
    for (let index = 0; index < count; index += 1) {
      scheduleBang(context, startAt + index * 0.36, boostedGain);
    }
  };

  if (context.state !== 'running') {
    context.resume().then(() => {
      if (context.state === 'running') schedule();
    }).catch(error => console.error('Could not start station alert audio:', error));
    return false;
  }

  schedule();
  return true;
}

export function notifyStationOrder({ ticketId, station, title, body }: StationAlertOptions) {
  if (ticketId === null || ticketId === undefined || String(ticketId).trim() === '') return false;

  const ticketKey = `${station}:${String(ticketId)}`;
  if (notifiedTickets.has(ticketKey)) return false;
  notifiedTickets.add(ticketKey);

  playSynthBang({ repeat: 2, gain: 2.2 });

  if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
    const options = {
      body,
      tag: `station-${ticketKey}`,
      silent: true,
      requireInteraction: true,
    };
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      void navigator.serviceWorker.ready
        .then(registration => registration.showNotification(title, options))
        .catch(error => console.error('Could not display station order notification:', error));
    } else {
      try {
        new Notification(title, options);
      } catch (error) {
        console.error('Could not display station order notification:', error);
      }
    }
  }
  return true;
}

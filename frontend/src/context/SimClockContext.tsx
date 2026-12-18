import React, { createContext, useContext, useState, useEffect } from 'react';
import { api, API_BASE } from '../services/api.js';

interface SimClockContextType {
  simTime: string;
  offsetHours: number;
  sseConnected: boolean;
  advanceTime: (hours: number) => Promise<void>;
  resetTime: () => Promise<void>;
  refreshClock: () => void;
}

const SimClockContext = createContext<SimClockContextType>({
  simTime: new Date().toISOString(),
  offsetHours: 0,
  sseConnected: false,
  advanceTime: async () => {},
  resetTime: async () => {},
  refreshClock: () => {},
});

const USE_EXPRESS_BACKEND = import.meta.env.VITE_USE_EXPRESS_BACKEND === 'true';

export const SimClockProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [simTime, setSimTime] = useState<string>(new Date().toISOString());
  const [offsetHours, setOffsetHours] = useState<number>(0);
  const [sseConnected, setSseConnected] = useState<boolean>(!USE_EXPRESS_BACKEND);

  const fetchClock = () => {
    api.getEngineStatus()
      .then(res => {
        if (res?.clock) {
          setSimTime(res.clock.now);
          setOffsetHours(res.clock.offsetHours);
        }
      })
      .catch(() => {});
  };

  useEffect(() => {
    fetchClock();

    // Local 1-second lightweight display tick without network calls
    const localTicker = setInterval(() => {
      setSimTime(new Date(Date.now() + offsetHours * 3600000).toISOString());
    }, 5000);

    // Only open EventSource when explicitly connected to an Express SSE server
    if (!USE_EXPRESS_BACKEND) {
      return () => clearInterval(localTicker);
    }

    const eventSource = new EventSource(`${API_BASE}/stream`);
    eventSource.onopen = () => setSseConnected(true);
    eventSource.addEventListener('clock.sync', (e: MessageEvent) => {
      try {
        const data = JSON.parse(e.data);
        setSimTime(data.now);
        setOffsetHours(data.offsetHours);
      } catch {}
    });
    eventSource.addEventListener('inventory.changed', () => fetchClock());
    eventSource.onerror = () => setSseConnected(false);

    return () => {
      clearInterval(localTicker);
      eventSource.close();
    };
  }, [offsetHours]);

  const advanceTime = async (hours: number) => {
    const res = await api.advanceSimTime(hours);
    const nextOffset = res?.offsetHours ?? (offsetHours + hours);
    setOffsetHours(nextOffset);
    setSimTime(new Date(Date.now() + nextOffset * 3600000).toISOString());
  };

  const resetTime = async () => {
    await api.resetSim();
    setOffsetHours(0);
    setSimTime(new Date().toISOString());
  };

  return (
    <SimClockContext.Provider value={{ simTime, offsetHours, sseConnected, advanceTime, resetTime, refreshClock: fetchClock }}>
      {children}
    </SimClockContext.Provider>
  );
};

export const useSimClock = () => useContext(SimClockContext);

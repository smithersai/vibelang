// Worker fixture that fails while its module loads, before it can park.
throw new Error("worker module failed to load");

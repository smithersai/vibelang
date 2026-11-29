// Worker fixture for pool.test.ts. Kernel ids select a behaviour.
import { $installWorker } from "../../src/pool.ts";

export const KERNEL_SQUARE = 1;
export const KERNEL_STRING = 2;
export const KERNEL_EXIT = 3;
export const KERNEL_THROW = 4;
export const KERNEL_STALL = 5;

const parked = new Int32Array(new SharedArrayBuffer(4));

$installWorker((kernelId, index, input, output, codec) => {
  switch (kernelId) {
    case KERNEL_SQUARE: {
      const n = codec.readInt32(input);
      codec.writeInt32(output, n * n);
      return 0;
    }
    case KERNEL_STRING: {
      const text = `${codec.readString(input)}#${index}:`.padEnd(codec.readInt32(input + 8), "x");
      codec.writeString(output, codec.arena, text);
      return 0;
    }
    case KERNEL_EXIT:
      if (index === 1) process.exit(7);
      return 0;
    case KERNEL_THROW:
      throw new Error("kernel defect");
    case KERNEL_STALL:
      Atomics.wait(parked, 0, 0, 2000);
      return 0;
    default:
      return 99;
  }
});

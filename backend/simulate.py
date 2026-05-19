"""
Simple simulator that opens multiple TCP connections and streams sample data every second.

Usage:
  python simulate.py --devices 3 --host 127.0.0.1 --port 5000
"""

from __future__ import annotations

import argparse
import asyncio
import json
import random
import string
from typing import List


def rand_device_id(n: int) -> str:
    return "IV_" + "".join(random.choices(string.ascii_uppercase + string.digits, k=n))


async def send_device(host: str, port: int, device_id: str) -> None:
    reader, writer = await asyncio.open_connection(host, port)
    try:
        while True:
            payload = {
                "device_id": device_id,
                "tube": random.choice(["LIQUID", "AIR"]),
                "drip_rate": round(random.uniform(30, 80), 2),
                "flow_rate": round(random.uniform(1.5, 4.5), 2),
                "remaining_time": random.randint(120, 400),
                "condition": random.choice(["FLOWING", "STOPPED"]),
                "status": random.choices(
                    ["NORMAL", "EMPTY", "BLOCKAGE", "HIGH_FLOW"],
                    weights=[0.8, 0.05, 0.1, 0.05],
                )[0],
                "patient_status": random.choice(["STABLE", "ATTENDED", "CRITICAL"]),
            }
            writer.write((json.dumps(payload) + "\n").encode())
            await writer.drain()
            await asyncio.sleep(1)
    except asyncio.CancelledError:
        writer.close()
        await writer.wait_closed()
        raise


async def main(devices: int, host: str, port: int) -> None:
    tasks: List[asyncio.Task] = []
    ids = [rand_device_id(3) for _ in range(devices)]
    for device_id in ids:
        tasks.append(asyncio.create_task(send_device(host, port, device_id)))
    try:
        await asyncio.gather(*tasks)
    except KeyboardInterrupt:
        for t in tasks:
            t.cancel()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--devices", type=int, default=3)
    parser.add_argument("--host", type=str, default="127.0.0.1")
    parser.add_argument("--port", type=int, default=5000)
    args = parser.parse_args()
    asyncio.run(main(args.devices, args.host, args.port))

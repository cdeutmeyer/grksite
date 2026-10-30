#!/usr/bin/env python3
"""Persistent PCA9685 writer. One I2C transaction per line, no process startup."""

import fcntl
import os
import sys

I2C_SLAVE = 0x0703
BUS = "/dev/i2c-4"
ADDR = 0x40


def write(fd, payload):
    os.write(fd, payload)


def write_byte(fd, reg, value):
    write(fd, bytes((reg, value & 0xFF)))


def main():
    fd = os.open(BUS, os.O_RDWR)
    fcntl.ioctl(fd, I2C_SLAVE, ADDR)
    write_byte(fd, 0x00, 0x10)
    write_byte(fd, 0xFE, 121)
    write_byte(fd, 0x00, 0x21)
    import time

    time.sleep(0.005)
    write_byte(fd, 0x00, 0xA1)
    write_byte(fd, 0x01, 0x04)
    print("ready", flush=True)

    for line in sys.stdin:
        parts = line.split()
        if len(parts) != 3 or parts[0] != "W":
            print("err bad command", flush=True)
            continue
        try:
            channel = int(parts[1])
            ticks = int(parts[2])
        except ValueError:
            print("err bad command", flush=True)
            continue
        if channel < 0 or channel > 15 or ticks < 0 or ticks > 4095:
            print("err out of range", flush=True)
            continue
        reg = 0x06 + channel * 4
        write(fd, bytes((reg, 0, 0, ticks & 0xFF, (ticks >> 8) & 0x0F)))
        print("ok", flush=True)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"err {exc}", flush=True)
        sys.exit(1)

export class SocketRateLimiter {
  private readonly buckets = new Map<string, Map<string, number[]>>();

  /**
   * Returns true if the request is allowed within the sliding window,
   * or false if the socket has exceeded maxRequests in windowMs.
   */
  allow(
    socketId: string,
    bucket: string,
    maxRequests: number,
    windowMs: number,
    now = Date.now()
  ): boolean {
    let socketBuckets = this.buckets.get(socketId);
    if (!socketBuckets) {
      socketBuckets = new Map();
      this.buckets.set(socketId, socketBuckets);
    }

    const cutoff = now - windowMs;
    const timestamps = socketBuckets.get(bucket) ?? [];
    const active = timestamps.filter((ts) => ts > cutoff);

    if (active.length >= maxRequests) {
      socketBuckets.set(bucket, active);
      return false;
    }

    active.push(now);
    socketBuckets.set(bucket, active);
    return true;
  }

  clearSocket(socketId: string): void {
    this.buckets.delete(socketId);
  }

  clearAll(): void {
    this.buckets.clear();
  }
}

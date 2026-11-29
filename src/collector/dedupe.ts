// 재연결 후 REST 백필 데이터와 WebSocket 실시간 데이터가 겹칠 수 있으므로
// 심볼별로 최근 체결번호를 기억해 중복을 제거한다. 메모리는 심볼당 maxSize로 제한.
export class RecentSeqFilter {
  private readonly seen = new Map<string, Set<string>>();

  constructor(private readonly maxSize = 5000) {}

  /** 처음 보는 체결이면 true, 중복이면 false */
  accept(symbol: string, seq: string): boolean {
    let set = this.seen.get(symbol);
    if (!set) {
      set = new Set();
      this.seen.set(symbol, set);
    }
    if (set.has(seq)) return false;
    set.add(seq);
    if (set.size > this.maxSize) {
      // Set은 삽입 순서를 유지하므로 가장 오래된 것부터 제거
      const oldest = set.values().next().value;
      if (oldest !== undefined) set.delete(oldest);
    }
    return true;
  }
}

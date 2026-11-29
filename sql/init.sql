-- docker-compose 최초 실행 시 MySQL 컨테이너가 자동으로 실행한다
CREATE TABLE IF NOT EXISTS candles_1m (
  symbol       VARCHAR(20)    NOT NULL,
  open_time    BIGINT         NOT NULL COMMENT '분 시작 시각 (epoch ms, UTC)',
  open         DECIMAL(24, 8) NOT NULL,
  high         DECIMAL(24, 8) NOT NULL,
  low          DECIMAL(24, 8) NOT NULL,
  close        DECIMAL(24, 8) NOT NULL,
  volume       DECIMAL(30, 8) NOT NULL,
  trade_count  INT UNSIGNED   NOT NULL,
  updated_at   TIMESTAMP(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  -- 조회 패턴이 "종목 + 시간 범위"이므로 이 순서의 PK가 곧 인덱스
  PRIMARY KEY (symbol, open_time)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4;

CREATE TABLE IF NOT EXISTS api_keys (
  id                  INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name                VARCHAR(100) NOT NULL COMMENT '고객사명',
  key_hash            CHAR(64)     NOT NULL COMMENT 'SHA-256(원본 키). 원본은 저장하지 않음',
  prefix              VARCHAR(16)  NOT NULL COMMENT '식별용 앞자리 (로그/지표에 사용)',
  rate_limit_per_min  INT UNSIGNED NOT NULL DEFAULT 120,
  created_at          TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  revoked_at          TIMESTAMP    NULL,
  UNIQUE KEY uk_key_hash (key_hash)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4;

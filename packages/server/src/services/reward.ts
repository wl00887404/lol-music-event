import { db } from "../db.ts";
import { user as userTable } from "../models/auth-schema.ts";
import {
  freeDrawReport,
  reward as rewardTable,
  playerMatchHistory,
} from "../models/schema.ts";
import {
  and,
  count,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lt,
  sql,
  desc,
  type InferSelectModel,
} from "drizzle-orm";
import { head } from "../libs/lodash.ts";
import { randomInt } from "node:crypto";
import { ApiError } from "../middlewares/errorHandler.ts";
import { tz } from "@date-fns/tz";
import { startOfDay, addDays, getDay, subDays } from "date-fns";
import paidRewards from "../data/paidRewards.ts";

export type RewardSetting = {
  key: string;
  name: string;
  price: number;
  limit: number; // 玩家兌換上限
  description: string;
  isMerch: boolean; // 實體商品
  unlimitedSupply: boolean; // 無限兌換

  // 每日抽獎的屬性
  dailyLimit: number; // 每日兌換上限
  weekdayChance: number;
  weekendChance: number;
};

type ClaimedReward = {
  id: string;
  code: string;
  claimedAt: Date | null;
  buttonText: string | null;
  key: string;
};
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const MAX_DICE = 100_000_000;
const NoPrizeCode = {
  reachDailyLimit: "CLAIM_COUNT_REACH_DAILY_LIMIT",
  outOfStock: "REWARD_OUT_OF_STOCK",
  reachUserLimit: "CLAIM_COUNT_REACH_USER_LIMIT",
  notEligible: "NOT_ELIGIBLE",
} as const;
const NO_PRIZE_CODES: string[] = Object.values(NoPrizeCode);
const BLOCKED_RIOT_ID_PREFIXES = ["toilaia", "1A2b3M4n", "xweuot23"];

const { END_DATE = "2026-12-01T00:00:00+08:00" } = process.env;
const FREE_DRAW_END_DATE = new Date(END_DATE);
const CLAIM_END_TIME = addDays(END_DATE, 2);

// 臨時活動規則（寫死）：已兌換過 EXTRA_BLOCKED_BY 任一項，就不能兌換 EXTRA_KEY。
// 刻意只擋單向：兌換 extra 之後才抽中 free-idol-card 的玩家不處理。活動結束後整段移除。
const EXTRA_KEY = "paid-idol-card-extra";
const EXTRA_BLOCKED_BY = ["paid-idol-card", "free-idol-card"];

export const FLASH_REWARD = {
  KEY: "world-championship-lottery-ticket",
  DISPLAY_TIME: new Date("2026-11-14T18:00:00+08:00").getTime(),
  CLAIM_BEGIN_TIME: new Date("2026-11-15T01:00:00+08:00").getTime(),
  CLAIM_END_TIME: new Date("2026-11-15T06:00:00+08:00").getTime(),
} as const;

const TAIPEI = tz("Asia/Taipei");

export function getTodayRange(now: Date = new Date()) {
  const start = startOfDay(now, { in: TAIPEI });
  const end = addDays(start, 1, { in: TAIPEI });
  return { start: new Date(start.getTime()), end: new Date(end.getTime()) };
}

const assertClaimWindow = (reward: RewardSetting) => {
  const now = Date.now();

  if (CLAIM_END_TIME.getTime() <= now) {
    throw new ApiError(403, {
      code: "CLAIM_EVENT_HAS_END",
      message: "活動已結束",
    });
  }

  if (reward.key === FLASH_REWARD.KEY) {
    if (now < FLASH_REWARD.CLAIM_BEGIN_TIME) {
      throw new ApiError(403, {
        code: "FLASH_REWARD_NOT_BEGIN",
        message: "尚未開放",
      });
    }
    if (FLASH_REWARD.CLAIM_END_TIME <= now) {
      throw new ApiError(403, {
        code: "FLASH_REWARD_HAS_END",
        message: "活動已結束",
      });
    }
  }
};

export const mkPaidRs = (
  o: Omit<RewardSetting, "dailyLimit" | "weekdayChance" | "weekendChance">,
): RewardSetting => ({
  ...o,
  dailyLimit: Infinity,
  weekdayChance: 0,
  weekendChance: 0,
});

export const mkFreeRs = (
  o: Omit<RewardSetting, "price" | "unlimitedSupply">,
): RewardSetting => ({
  ...o,
  price: 0,
  unlimitedSupply: false, // 免費獎勵一律從預建庫存領取
});

export const paidRewardSettings: RewardSetting[] = paidRewards.map((pr) =>
  mkPaidRs({
    key: pr.key,
    name: pr.name,
    description: pr.description,
    price: pr.price,
    limit: pr.limit, // 個人購買上限
    isMerch: pr.isMerch,
    unlimitedSupply: pr.unlimitedSupply, // 無庫存，每次購買新增一個庫存
  }),
);

export const freeRewardSettings = [
  {
    from: "paid-box",
    to: "free-box",
    dailyLimit: Infinity,
    weekdayChance: 15_000_000,
    weekendChance: 15_000_000,
    limit: Infinity,
  },
  {
    from: "paid-ball",
    to: "free-ball",
    dailyLimit: Infinity,
    weekdayChance: 15_000_000,
    weekendChance: 15_000_000,
    limit: Infinity,
  },
  {
    from: "paid-my-card-150",
    to: "free-my-card-150",
    dailyLimit: 1,
    weekdayChance: 0,
    weekendChance: 6_667,
    limit: Infinity,
  },
  {
    from: "paid-my-card-300",
    to: "free-my-card-300",
    dailyLimit: 1,
    weekdayChance: 0,
    weekendChance: 6_667,
    limit: Infinity,
  },
  {
    from: "paid-idol-box",
    to: "free-idol-box",
    dailyLimit: 1,
    weekdayChance: 0,
    weekendChance: 6_667,
    limit: Infinity,
  },
  {
    from: "paid-idol-card",
    to: "free-idol-card",
    dailyLimit: Infinity,
    weekdayChance: 8_571,
    weekendChance: 0,
    limit: Infinity,
  },
].map((s) => {
  const origin = paidRewards.find((pr) => pr.key === s.from);
  if (!origin) {
    throw new Error("抽獎商品缺漏");
  }

  return mkFreeRs({
    key: s.to,
    name: origin.name,
    description: origin.description,
    dailyLimit: s.dailyLimit,
    weekdayChance: s.weekdayChance,
    weekendChance: s.weekendChance,
    limit: s.limit,
    isMerch: origin.isMerch,
  });
});

export const lotteryRewardSettings = [
  ...freeRewardSettings,
  ...paidRewardSettings,
].filter((rs) => {
  return rs.unlimitedSupply;
});

const stockMap: Map<string, number> = new Map();

const loadStock = async () => {
  const results = await db
    .select({ key: rewardTable.key, count: count() })
    .from(rewardTable)
    .where(isNull(rewardTable.claimerId))
    .groupBy(rewardTable.key);

  const allSettings = [...paidRewardSettings, ...freeRewardSettings];

  for (const s of allSettings) {
    if (s.unlimitedSupply) {
      stockMap.set(s.key, Infinity);
    } else {
      const count = results.find((r) => r.key === s.key)?.count || 0;
      stockMap.set(s.key, count);
    }
  }
};

const isEligible = (key: string, rewards: { key: string }[]) => {
  if (key !== EXTRA_KEY) return true;

  return !rewards.some((r) => EXTRA_BLOCKED_BY.includes(r.key));
};

export const claimRewardInTx = async (
  tx: Tx,
  userId: string,
  targetReward: RewardSetting,
): Promise<ClaimedReward> => {
  const { start, end } = getTodayRange();

  assertClaimWindow(targetReward);

  // 1. 鎖住該玩家：同一玩家的請求序列化（保護「點數」與「個人上限」）
  const me = await tx
    .select({ score: userTable.score })
    .from(userTable)
    .where(eq(userTable.id, userId))
    .for("update")
    .then(head);

  if (!me) {
    throw new ApiError(404, {
      code: "USER_NOT_FOUND",
      message: "查無此使用者",
    });
  }

  // 2. 鎖住該獎勵：所有玩家的請求序列化（保護「每日上限」）
  if (Number.isFinite(targetReward.dailyLimit)) {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${"claim-reward:" + targetReward.key}))`,
    );

    const { count: todayCount } = await tx
      .select({ count: count() })
      .from(rewardTable)
      .where(
        and(
          eq(rewardTable.key, targetReward.key),
          gte(rewardTable.claimedAt, start),
          lt(rewardTable.claimedAt, end),
        ),
      )
      .then((rows) => rows[0]);

    if (todayCount >= targetReward.dailyLimit) {
      throw new ApiError(403, {
        code: NoPrizeCode.reachDailyLimit,
        message: "兌換數量已達當日上限",
      });
    }
  }

  // 3. 個人點數、兌換上限、兌換資格
  const myRewards = await tx
    .select({ key: rewardTable.key, price: rewardTable.price })
    .from(rewardTable)
    .where(eq(rewardTable.claimerId, userId));

  if (targetReward.price > 0) {
    const spentScore = myRewards.reduce((a, r) => a + (r.price || 0), 0);
    if ((me.score || 0) < spentScore + targetReward.price) {
      throw new ApiError(403, {
        code: "SCORE_NOT_ENOUGH",
        message: "點數不足",
      });
    }
  }

  const claimedCount = myRewards.filter(
    (r) => r.key === targetReward.key,
  ).length;

  if (claimedCount >= targetReward.limit) {
    throw new ApiError(403, {
      code: NoPrizeCode.reachUserLimit,
      message: "兌換數量已達使用者上限",
    });
  }

  if (!isEligible(targetReward.key, myRewards)) {
    throw new ApiError(403, {
      code: NoPrizeCode.notEligible,
      message: "不符合兌換資格",
    });
  }

  const doClaim = async () => {
    // 4. 無限購買商品，插入一筆購買紀錄
    if (targetReward.unlimitedSupply) {
      const id = crypto.randomUUID();
      const [claimed] = await tx
        .insert(rewardTable)
        .values({
          id,
          key: targetReward.key,
          code: `${targetReward.key}-${id}`,
          claimerId: userId,
          claimedAt: new Date(),
          price: targetReward.price,
        })
        .returning({
          id: rewardTable.id,
          code: rewardTable.code,
          claimedAt: rewardTable.claimedAt,
          buttonText: rewardTable.buttonText,
        });

      return claimed;
    } else {
      // 4. 原子地搶一件庫存
      const candidate = tx
        .select({ id: rewardTable.id })
        .from(rewardTable)
        .where(
          and(
            isNull(rewardTable.claimerId),
            eq(rewardTable.key, targetReward.key),
          ),
        )
        .limit(1)
        .for("update", { skipLocked: true });

      const [claimed] = await tx
        .update(rewardTable)
        .set({
          claimerId: userId,
          claimedAt: new Date(),
          price: targetReward.price,
        })
        .where(
          and(
            inArray(rewardTable.id, candidate),
            isNull(rewardTable.claimerId),
          ),
        )
        .returning({
          id: rewardTable.id,
          code: rewardTable.code,
          claimedAt: rewardTable.claimedAt,
          buttonText: rewardTable.buttonText,
        });

      return claimed;
    }
  };

  const claimed = await doClaim();

  if (!claimed) {
    throw new ApiError(409, {
      code: NoPrizeCode.outOfStock,
      message: "領取失敗，該獎勵已兌換完畢",
    });
  }

  const stockCount = stockMap.get(targetReward.key) || 1;
  stockMap.set(targetReward.key, stockCount - 1);

  return {
    id: claimed.id,
    code: claimed.code,
    claimedAt: claimed.claimedAt,
    buttonText: claimed.buttonText,
    key: targetReward.key,
  };
};

const claimPaidReward = async (
  userId: string,
  targetKey: string,
  targetPrice: number,
) => {
  const targetReward = paidRewardSettings.find((rs) => rs.key === targetKey);
  if (!targetReward) {
    throw new ApiError(404, {
      code: "REWARD_NOT_FOUND",
      message: "查無此獎勵",
    });
  }

  if (targetReward.price !== targetPrice) {
    throw new ApiError(400, {
      code: "PRICE_NOT_MATCH",
      message: "獎勵價格不符，請重新整理畫面",
    });
  }

  return db.transaction((tx) => claimRewardInTx(tx, userId, targetReward));
};

const randomFreeReward = () => {
  const day = getDay(new Date(), { in: TAIPEI });
  const isWeekend = day === 6 || day === 0;

  let dice = randomInt(1, MAX_DICE + 1); // 1 ~ MAX_DICE，上界 exclusive

  for (const rs of freeRewardSettings) {
    dice -= isWeekend ? rs.weekendChance : rs.weekdayChance;
    if (dice <= 0) return rs;
  }

  return null;
};

type FreeRewardResult = {
  win: boolean;
  chancesLeft: number;
  reward: ClaimedReward | null;
};

const claimFreeReward = async (
  user: InferSelectModel<typeof userTable>,
  // 測試用：undefined = 正常隨機抽；null = 強制銘謝惠顧；RewardSetting = 強制抽中該獎
  pickReward?: RewardSetting | null,
): Promise<FreeRewardResult> => {
  const userId = user.id;
  const now = Date.now();

  if (FREE_DRAW_END_DATE.getTime() <= now) {
    throw new ApiError(403, {
      code: "FREE_DRAW_EVENT_HAS_END",
      message: "活動已結束",
    });
  }

  return db.transaction(async (tx) => {
    // 1. 扣一次抽獎次數：單語句原子操作，WHERE 保證不會扣成負數
    const [spent] = await tx
      .update(userTable)
      .set({ freeDrawChances: sql`${userTable.freeDrawChances} - 1` })
      .where(and(eq(userTable.id, userId), gt(userTable.freeDrawChances, 0)))
      .returning({ chancesLeft: userTable.freeDrawChances });

    if (!spent) {
      throw new ApiError(403, {
        code: "DRAW_CHANCE_NOT_ENOUGH",
        message: "抽獎次數不足",
      });
    }

    const chancesLeft = spent.chancesLeft || 0;

    const hasPlayed = user.puuid
      ? (
          await tx
            .select({ id: playerMatchHistory.puuid })
            .from(playerMatchHistory)
            .where(eq(playerMatchHistory.puuid, user.puuid))
            .limit(1)
        ).length > 0
      : false;

    const isBlockedRiotId = BLOCKED_RIOT_ID_PREFIXES.some((p) =>
      user.riotId?.startsWith(p),
    );

    if (!hasPlayed || isBlockedRiotId) {
      return { win: false, chancesLeft, reward: null }; // 銘謝惠顧
    }

    // 2. 擲骰
    const targetReward =
      pickReward === undefined ? randomFreeReward() : pickReward;
    if (targetReward === null) {
      return { win: false, chancesLeft, reward: null }; // 銘謝惠顧
    }

    // 3. 領獎：放在 save point 內，領獎失敗只會回滾這一段，不會連帶回滾步驟 1 的扣次數
    try {
      const reward = await tx.transaction((sp) => {
        return claimRewardInTx(sp, userId, targetReward);
      });
      return { win: true, reward, chancesLeft };
    } catch (err) {
      if (err instanceof ApiError && NO_PRIZE_CODES.includes(err.body?.code)) {
        return { win: false, reward: null, chancesLeft }; // 抽到但今日發完 / 沒庫存
      }
      throw err; // 非預期錯誤：整個 transaction 回滾，次數會退回
    }
  });
};

const rewardSettingMap: Map<string, RewardSetting> = new Map();

const validRewardSettings = () => {
  // 付費商品：非無限供應者必須有明確的個人上限（非負整數）
  for (const rs of paidRewardSettings) {
    if (!rs.unlimitedSupply && !(Number.isInteger(rs.limit) && rs.limit >= 0)) {
      throw new Error(`${rs.key} 的 limit 必須是非負整數`);
    }
  }

  const rsList = [...paidRewardSettings, ...freeRewardSettings];

  for (const rs of rsList) {
    if (rewardSettingMap.has(rs.key)) {
      throw new Error(`${rs.key} 衝突`);
    } else {
      rewardSettingMap.set(rs.key, rs);
    }
  }

  for (const key of ["weekdayChance", "weekendChance"] as const) {
    const sum = freeRewardSettings.reduce((s, r) => s + r[key], 0);
    if (sum > MAX_DICE) {
      throw new Error(`${key} 總和超過 MAX_DICE`);
    }
  }

  // 寫死的資格規則引用的 key 必須存在，避免打錯字時規則悄悄失效
  for (const key of [EXTRA_KEY, ...EXTRA_BLOCKED_BY]) {
    if (!rewardSettingMap.has(key)) {
      throw new Error(`資格規則引用了不存在的獎勵：${key}`);
    }
  }

  // 限時商品：key 必須存在、時間必須有效且順序正確，否則時間窗會悄悄失效
  const { KEY, DISPLAY_TIME, CLAIM_BEGIN_TIME, CLAIM_END_TIME } = FLASH_REWARD;
  if (!rewardSettingMap.has(KEY)) {
    throw new Error(`限時商品引用了不存在的獎勵：${KEY}`);
  }
  if (
    ![DISPLAY_TIME, CLAIM_BEGIN_TIME, CLAIM_END_TIME].every(Number.isFinite) ||
    !(DISPLAY_TIME <= CLAIM_BEGIN_TIME && CLAIM_BEGIN_TIME < CLAIM_END_TIME)
  ) {
    throw new Error("FLASH_REWARD 的時間設定無效");
  }
};

validRewardSettings();

const getRewardSetting = (key: string) => {
  const setting = rewardService.rewardSettingMap.get(key);

  if (setting) return setting;

  const unknownSetting: RewardSetting = {
    key: key,
    name: "unknown reward",
    description: "",
    price: 65535,
    limit: 0,
    isMerch: false,
    dailyLimit: 0,
    weekdayChance: 0,
    weekendChance: 0,
    unlimitedSupply: false,
  };

  return unknownSetting;
};

const getMyRewards = async (userId: string, type: "free" | "paid" | "all") => {
  const getSettings = () => {
    if (type === "free") return freeRewardSettings;
    if (type === "paid") return paidRewardSettings;

    return [...freeRewardSettings, ...paidRewardSettings];
  };
  const settings = getSettings();
  const keys = settings.map((s) => s.key);

  const results = await db
    .select()
    .from(rewardTable)
    .where(
      and(inArray(rewardTable.key, keys), eq(rewardTable.claimerId, userId)),
    )
    .orderBy(desc(rewardTable.claimedAt));

  return results;
};

const claimAllIn = async (
  userId: string,
  targetKey: string,
  targetPrice: number,
) => {
  const reward = paidRewardSettings.find((rs) => rs.key === targetKey);

  if (!reward) {
    throw new ApiError(404, {
      code: "REWARD_NOT_FOUND",
      message: "查無此獎勵",
    });
  }

  if (reward.price !== targetPrice) {
    throw new ApiError(400, {
      code: "PRICE_NOT_MATCH",
      message: "獎勵價格不符，請重新整理畫面",
    });
  }

  return db.transaction(async (tx) => {
    if (
      !reward.unlimitedSupply ||
      !Number.isFinite(reward.price) ||
      reward.price <= 0
    ) {
      throw new ApiError(500, {
        code: "INVALID_REWARD_SETTING",
        message: "獎勵設定不支援 all in",
      });
    }

    assertClaimWindow(reward);

    // 1. 鎖玩家（與 claimRewardInTx 相同的鎖順序：user -> reward）
    const me = await tx
      .select({ score: userTable.score })
      .from(userTable)
      .where(eq(userTable.id, userId))
      .for("update")
      .then(head);

    if (!me) {
      throw new ApiError(404, {
        code: "USER_NOT_FOUND",
        message: "查無此使用者",
      });
    }

    // 2. 每日上限（若有）：鎖獎勵後算剩餘額度
    let cap = Infinity;

    if (Number.isFinite(reward.dailyLimit)) {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext(${"claim-reward:" + reward.key}))`,
      );

      const { start, end } = getTodayRange();
      const { count: todayCount } = await tx
        .select({ count: count() })
        .from(rewardTable)
        .where(
          and(
            eq(rewardTable.key, reward.key),
            gte(rewardTable.claimedAt, start),
            lt(rewardTable.claimedAt, end),
          ),
        )
        .then((rows) => rows[0]);

      const remainingToday = reward.dailyLimit - todayCount;
      if (remainingToday <= 0) {
        throw new ApiError(403, {
          code: NoPrizeCode.reachDailyLimit,
          message: "兌換數量已達當日上限",
        });
      }
      cap = Math.min(cap, remainingToday);
    }

    // 3. 個人狀態（只讀一次）
    const myRewards = await tx
      .select({ key: rewardTable.key, price: rewardTable.price })
      .from(rewardTable)
      .where(eq(rewardTable.claimerId, userId));

    const spent = myRewards.reduce((a, r) => a + (r.price || 0), 0);
    const claimedCount = myRewards.filter((r) => r.key === reward.key).length;

    if (Number.isFinite(reward.limit)) {
      const remainingUser = reward.limit - claimedCount;
      if (remainingUser <= 0) {
        throw new ApiError(403, {
          code: NoPrizeCode.reachUserLimit,
          message: "兌換數量已達使用者上限",
        });
      }
      cap = Math.min(cap, remainingUser);
    }

    if (!isEligible(reward.key, myRewards)) {
      throw new ApiError(403, {
        code: NoPrizeCode.notEligible,
        message: "不符合兌換資格",
      });
    }

    // 4. 可買張數 = min(買得起, 各種上限)
    const affordable = Math.floor(((me.score || 0) - spent) / reward.price);
    if (affordable <= 0) {
      throw new ApiError(403, {
        code: "SCORE_NOT_ENOUGH",
        message: "點數不足",
      });
    }

    const n = Math.min(affordable, cap);
    const claimedAt = new Date();

    const rows = Array.from({ length: n }, () => {
      const id = crypto.randomUUID();
      return {
        id,
        key: reward.key,
        code: `${reward.key}-${id}`,
        claimerId: userId,
        claimedAt,
        price: reward.price,
      };
    });

    // Postgres 單一 statement 上限 65535 個參數，分批 insert
    for (let i = 0; i < rows.length; i += 1000) {
      await tx.insert(rewardTable).values(rows.slice(i, i + 1000));
    }

    return { count: n, spent: n * reward.price, claimedAt };
  });
};

export const rewardService = {
  claimPaidReward,
  claimFreeReward,
  resetFreeDrawChance: async (nextCount = 1) => {
    try {
      const userResult = await db
        .select({ count: count() })
        .from(userTable)
        .where(eq(userTable.freeDrawChances, 0))
        .then(head);
      const { start: yesterdayStart, end: yesterdayEnd } = getTodayRange(
        subDays(new Date(), 1, { in: TAIPEI }),
      );
      const rewardResults = await db
        .select({ key: rewardTable.key, count: count() })
        .from(rewardTable)
        .where(
          and(
            gte(rewardTable.claimedAt, yesterdayStart),
            lt(rewardTable.claimedAt, yesterdayEnd),
            inArray(
              rewardTable.key,
              freeRewardSettings.map((fr) => fr.key),
            ),
          ),
        )
        .groupBy(rewardTable.key);

      await db.insert(freeDrawReport).values({
        date: yesterdayStart,
        drawCount: userResult?.count || 0,
        rewards: rewardResults,
      });
    } catch (e) {}

    await db.update(userTable).set({ freeDrawChances: nextCount });
  },
  stockMap,
  loadStock,
  rewardSettingMap,
  getRewardSetting,
  paidRewardSettings,
  getMyRewards,
  isEligible,
  claimAllIn,
};

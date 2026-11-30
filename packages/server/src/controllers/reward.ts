import express from "express";
import { requireAuth } from "../auth.ts";
import { rewardService } from "../services/reward.ts";
import { type PublicReward } from "../types.ts";
import { ApiError } from "../middlewares/errorHandler.ts";

const URL = "/api/rewards";

const rewardRouter = express.Router();

rewardRouter.use(URL, requireAuth);

rewardRouter.post(`${URL}/claim`, async (req, res) => {
  const me = req.user!;
  const { key } = req.body;
  const price = Number(req.body.price);

  const reward = await rewardService.claimPaidReward(me.id, key, price);
  const setting = rewardService.getRewardSetting(reward.key);

  const publicReward: PublicReward = {
    key: setting.key,
    name: setting.name,
    description: setting.description,
    claimedAt: reward.claimedAt,
    isMerch: setting.isMerch,
    price: setting.price,
    buttonText: reward.buttonText,
    eligible: true, // 不會用到的欄位，應該可以隨意傳

    // 無兌換上限，不回傳 code，避免誤判顯示兌換按鈕
    code: setting.limit === Infinity ? null : reward.code,
    // 無兌換上限，永遠可以再換一個
    available: setting.limit === Infinity ? true : false,
  };

  return res.send({ reward: publicReward });
});

rewardRouter.post(`${URL}/lucky-draw`, async (req, res) => {
  const me = req.user!;
  const { reward } = await rewardService.claimFreeReward(me);

  if (!reward) {
    return res.send({ reward: null });
  }

  const setting = rewardService.getRewardSetting(reward.key);
  const publicReward: PublicReward = {
    key: setting.key,
    name: setting.name,
    description: setting.description,
    code: reward.code,
    price: setting.price,
    isMerch: setting.isMerch,
    available: false, // 不會用到的欄位，應該可以隨意傳
    claimedAt: reward.claimedAt,
    buttonText: reward.buttonText,
    eligible: true, // 不會用到的欄位，應該可以隨意傳
  };

  return res.send({ reward: publicReward });
});

rewardRouter.post(
  `${URL}/claim-lottery-ticket-to-bankrupt`,
  async (req, res) => {
    const me = req.user!;
    const price = Number(req.body.price);

    let reward;
    try {
      while (true) {
        reward = await rewardService.claimPaidReward(
          me.id,
          "lottery-ticket",
          price,
        );
      }
    } catch (err) {
      const isApiError = err instanceof ApiError;
      if (!isApiError || err.body.code !== "SCORE_NOT_ENOUGH") {
        throw err;
      }
    }

    const setting = rewardService.getRewardSetting("lottery-ticket");

    const publicReward: PublicReward = {
      key: setting.key,
      name: setting.name,
      description: setting.description,
      claimedAt: reward?.claimedAt || new Date(),
      isMerch: setting.isMerch,
      price: setting.price,
      buttonText: null,
      eligible: true, // 不會用到的欄位，應該可以隨意傳

      // 無兌換上限，不回傳 code，避免誤判顯示兌換按鈕
      code: null,
      // 無兌換上限，永遠可以再換一個
      available: true,
    };

    return res.send({ reward: publicReward });
  },
);

export default rewardRouter;

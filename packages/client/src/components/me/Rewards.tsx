import { cn } from "@/libs/utils";

import useTeam from "@/hooks/useTeam";
import { Team } from "@/types";
import { type Reward } from "@/apis";
import useRewards from "@/hooks/useRewards";
import {
  getClaimedMerchButtonText,
  getIconSrc,
} from "../dialogs/reward/helper";
import BaseButton from "../BaseButton";
import ClaimDialog from "../dialogs/reward/ClaimDialog";
import { useState } from "react";
import useMyBalance from "@/hooks/useMyBalance";
import { useViewport } from "../viewportStore";
import { bgImgUri, imgUri } from "@/libs/uris";
import { ClAIM_END_TIME, FLASH_REWARD } from "@/const";
import useNow from "@/hooks/useNow";

function Header(props: { titleColor: string }) {
  const { titleColor } = props;
  const team = useTeam();
  const { data: balance } = useMyBalance();

  const renderBalance = () => {
    return balance === undefined ? "-" : balance.balance;
  };

  const viewport = useViewport();
  const prefix = viewport === "mobile" ? "m-" : "";

  return (
    <div
      className="bg-repeat-y bg-top bg-[size:auto_100%] h-[4.8125em] md:h-[12.1875em]"
      style={{
        backgroundImage: bgImgUri(`/icons/${team}/${prefix}reward-bg-top.png`),
      }}
    >
      <div
        className="pl-[1.5em] md:pl-[3.5em] pt-[1.15625em] md:pt-[3.3125em]"
        style={{ color: titleColor }}
      >
        <div className="text-[1.5em] md:text-[4.125em] font-[700]">
          獎勵兌換
        </div>
        <div className="mt-[0.375em] md:mt-[0.5em]">
          <span className="text-[0.6875em] md:text-[1.5em] font-[400] md:font-[700]">
            目前持有點數：{renderBalance()} 點
          </span>
        </div>
      </div>
    </div>
  );
}

function RewardItem(props: { reward: Reward; balance: number }) {
  const { reward } = props;
  const team = useTeam();
  const iconSrc = getIconSrc(reward.key);
  const [open, setOpen] = useState(false);

  const isFlashReward = reward.key === FLASH_REWARD.KEY;
  const now = useNow(isFlashReward);

  if (isFlashReward && now < FLASH_REWARD.DISPLAY_TIME) {
    return null;
  }

  const renderPrice = () => {
    const textClassName = "text-[0.71875em] md:text-[1.4375em] font-[700]";

    if (isFlashReward && now < FLASH_REWARD.CLAIM_BEGIN_TIME) {
      return <span className={textClassName}>尚未開放</span>;
    }

    if (reward.code) {
      if (isFlashReward) {
        return <span className={textClassName}>兌換完成</span>;
      }

      return (
        <span className={textClassName}>
          {reward.isMerch ? getClaimedMerchButtonText(reward) : "前往兌換"}
        </span>
      );
    }

    if (ClAIM_END_TIME <= now) {
      return <span className={textClassName}>活動已結束</span>;
    }

    if (isFlashReward && FLASH_REWARD.CLAIM_END_TIME <= now) {
      return <span className={textClassName}>活動已結束</span>;
    }

    if (!reward.available) {
      return <span className={textClassName}>已兌換完畢</span>;
    }

    if (!reward.eligible) {
      return <span className={textClassName}>不符合資格</span>;
    }

    if (reward.price === 0) {
      return <span className={textClassName}>免費兌換</span>;
    }

    return (
      <>
        <span className="text-[0.71875em] md:text-[1.4375em] font-[BeaufortforLOL]">
          {reward.price}
        </span>
        <span className="text-[0.5625em] md:text-[1.125em] font-[700]">點</span>
      </>
    );
  };

  const uri = imgUri(`/icons/${team}/reward-item-bg.png`);
  const style = { backgroundImage: `url('${uri}')` };

  return (
    <>
      <BaseButton
        className={cn(
          "w-full max-w-[8.875em] h-[9.625em] md:max-w-[17.75em] md:h-[19.25em] bg-cover",
          "relative pt-[0.90625em] md:pt-[1.8125em] flex items-start text-[#000000]",
        )}
        style={style}
        onClick={() => {
          setOpen(true);
        }}
      >
        <div className="w-[7.28125em] h-[7.28125em] md:w-[14.5625em] md:h-[14.5625em] grid place-items-center mx-auto">
          <img
            src={iconSrc}
            alt={reward.name}
            className="aspect-[1/1] w-[80%]"
          />
        </div>
        <div
          className={cn(
            "leading-[0.71875em] md:leading-[1.4375em]",
            "bottom-[1.09375em] md:bottom-[2.1875em]",
            "text-center absolute left-0 w-full",
          )}
        >
          {renderPrice()}
        </div>
      </BaseButton>
      <ClaimDialog reward={reward} open={open} onOpenChange={setOpen} />
    </>
  );
}

function Body(props: { balance?: number }) {
  const { balance = 0 } = props;
  const team = useTeam();
  const { data } = useRewards();
  const items = data?.rewards || [];
  const viewport = useViewport();
  const prefix = viewport === "mobile" ? "m-" : "";

  const uri = imgUri(`/icons/${team}/${prefix}reward-bg-middle.png`);
  const style = { backgroundImage: `url('${uri}')` };

  //  306
  return (
    <div
      className={cn(
        "bg-repeat-y bg-top px-[1.125em] justify-items-center grid",
        "min-h-[9.5625em] md:min-h-[19.125em]",
        "grid-cols-[repeat(auto-fill,minmax(8.875em,1fr))] md:grid-cols-[repeat(auto-fill,minmax(17.75em,1fr))]",
        "bg-[size:auto_9.5625em] md:bg-[size:auto_19.125em]",
      )}
      style={style}
    >
      {items.map((item, index) => {
        return <RewardItem key={index} reward={item} balance={balance} />;
      })}
    </div>
  );
}

function Footer() {
  const team = useTeam();
  const viewport = useViewport();
  const prefix = viewport === "mobile" ? "m-" : "";

  const uri = imgUri(`/icons/${team}/${prefix}reward-bg-bottom.png`);
  const style = { backgroundImage: `url('${uri}')` };

  return (
    <div
      className="h-[1.875em] md:h-[3.4375em] bg-[size:auto_100%]"
      style={style}
    />
  );
}

function Rewards() {
  const team = useTeam();

  const getTheme = () => {
    if (team === Team.heartSteel) {
      return {
        titleColor: "#fff9e5",
      };
    }

    if (team === Team.trueDamage) {
      return {
        titleColor: "#ffffff",
      };
    }

    return {
      titleColor: "#fff9e5",
    };
  };

  const { titleColor } = getTheme();

  return (
    <div className="relative">
      <Header titleColor={titleColor} />
      <Body />
      <Footer />
    </div>
  );
}

export default Rewards;

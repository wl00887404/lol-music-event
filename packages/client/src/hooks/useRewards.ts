import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { getRewards } from "@/apis";
import { authClient } from "@/libs/auth-client";

function useRewards() {
  const { data: session } = authClient.useSession();
  const { data, isPending, refetch } = useQuery({
    queryKey: ["me", "rewards", "paid"],
    queryFn: () => {
      return getRewards("paid");
    },
    placeholderData: keepPreviousData,
    enabled: Boolean(session?.user),
  });

  return { data, isPending, refetch };
}

export default useRewards;

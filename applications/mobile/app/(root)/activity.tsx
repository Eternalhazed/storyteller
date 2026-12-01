import { BookActivity } from "@/components/HomeRequests"
import { RequestPage } from "@/components/RequestPage"
import { useIsFocused } from "@/hooks/useIsFocused"

export default function ActivityScreen() {
  const focused = useIsFocused()
  return (
    <RequestPage>
      <BookActivity focused={focused} />
    </RequestPage>
  )
}

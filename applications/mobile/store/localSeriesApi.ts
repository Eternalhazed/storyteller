import {
  type AccountSeriesSummaries,
  listSeriesSummaries,
} from "@/database/series"

import { localApi } from "./localApi"

export const localSeriesApi = localApi.injectEndpoints({
  endpoints: (build) => ({
    listLocalSeriesSummaries: build.query<AccountSeriesSummaries[], void>({
      async queryFn() {
        return { data: await listSeriesSummaries() }
      },
      providesTags: ["Series", "Servers"],
    }),
  }),
})

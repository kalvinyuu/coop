import { createAuth } from "@shopg41/auth"

const plans = [
  { name: "The Coop Free" },
  { name: "The Coop Creator", priceId: "price_1UGL18Lt8ZHkUOkn0H7RxuYH" },
  { name: "The Coop Pro", priceId: "price_1UGL19Lt8ZHkUOkntYD4MbtD" },
]

export const { auth, db } = createAuth({
  plans,
  freePlanName: "The Coop Free",
})

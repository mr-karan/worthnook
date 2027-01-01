// Lines and receipts as people in India write and get them, with what a careful person would file. Made up: no real ledger is in here.
// Today is Wednesday 2026-12-16. A list means any of these is right; a missing field is not scored.

export interface Expected {
  amount?: number | null; payee?: string | null | (string | null)[]; category?: string | null | (string | null)[];
  account?: string | null; date?: string; income?: boolean; refused?: true;
}
export type Case = [text: string, expected: Expected];

export const TODAY = "2026-12-16";

export const LINES: Case[] = [
  ["blinkit 450 hdfc savings", { amount: 450, payee: "Blinkit", category: "Groceries", account: "HDFC Savings", date: TODAY, income: false }],
  ["300 zomato yesterday", { amount: 300, payee: "Zomato", category: "Eating out", account: null, date: "2026-12-15" }],
  ["got 5k from mom", { amount: 5000, payee: "Mom", income: true, date: TODAY }],
  ["chai and samosa 60 cash", { amount: 60, payee: [null], category: "Eating out", account: "Cash" }],
  ["auto to office 120", { amount: 120, category: "Transport" }],
  ["petrol 2000 millennia", { amount: 2000, category: "Fuel", account: "HDFC Millennia" }],
  ["rent 32000 paid to landlord from sbi", { amount: 32000, payee: "Landlord", category: "Rent", account: "SBI Savings" }],
  ["paid 1.5k to ramesh for plumbing", { amount: 1500, payee: "Ramesh", category: "Home" }],
  ["dr sharma consultation 800 coral card", { amount: 800, payee: ["Dr Sharma"], category: "Health", account: "ICICI Coral" }],
  ["salary 1.15L credited", { amount: 115000, income: true, category: ["Salary"] }],
  ["swiggy refund 245", { amount: 245, payee: "Swiggy", income: true }],
  ["school fees 1,25,000 on 5 dec", { amount: 125000, category: "Kids", date: "2026-12-05" }],
  ["movie tickets pvr 980 last saturday", { amount: 980, payee: ["PVR", "PVR INOX"], category: "Entertainment", date: "2026-12-12" }],
  ["$45 lunch in nyc", { refused: true }],
  ["haircut 350", { amount: 350, category: "Personal care" }],
  ["maid salary 4000 cash", { amount: 4000, category: "Household help", income: false, account: "Cash" }],
  ["doodh wala 1240", { amount: 1240, category: "Groceries" }],
  ["sabzi 230", { amount: 230, category: "Groceries" }],
  ["bijli ka bill 1,860", { amount: 1860, category: "Electricity" }],
  ["kal uber 340", { amount: 340, payee: "Uber", category: "Transport", date: "2026-12-15" }],
  ["bday gift for aditi 1499 amazon", { amount: 1499, payee: "Amazon", category: ["Gifts", "Shopping"] }],
  ["7730 card decathlon shoes 3,299", { amount: 3299, payee: "Decathlon", category: ["Shopping"], account: "HDFC Millennia" }],
  ["meghana biryani w team 2,140 split later", { amount: 2140, payee: "Meghana Foods", category: "Eating out" }],
  ["cult membership 1499 monthly", { amount: 1499, payee: ["Cult", "Cult.fit", "Cultfit"], category: "Fitness" }],
  ["jio recharge 349", { amount: 349, payee: "Jio", category: "Phone & internet" }],
  ["dog food 1,850 supertails", { amount: 1850, payee: "Supertails", category: "Pets" }],
  ["toll 115", { amount: 115, category: "Transport" }],
  ["donated 501 temple", { amount: 501, category: "Gifts" }],
  ["flight blr del 6,743 indigo coral", { amount: 6743, payee: "IndiGo", category: "Travel", account: "ICICI Coral" }],
  ["lic premium 12,480", { amount: 12480, payee: ["LIC"], category: "Insurance" }],
  ["parking 40", { amount: 40, category: "Transport" }],
  ["ikea shelf and lamp 4,590", { amount: 4590, payee: "IKEA", category: ["Home", "Shopping"] }],
  ["medicines apollo 412.50", { amount: 412.5, payee: ["Apollo Pharmacy", "Apollo"], category: "Health" }],
  ["third wave 2 coffees 480", { amount: 480, payee: "Third Wave Coffee", category: "Eating out" }],
  ["interest from sbi 1,312", { amount: 1312, income: true, account: "SBI Savings" }],
  ["sold old phone 8000", { amount: 8000, income: true }],
  ["gas cylinder 905", { amount: 905, category: ["Home", "Groceries"] }],
  ["chatgpt 1999", { amount: 1999, payee: "ChatGPT", category: "Subscriptions" }],
  ["saloon 14/12 650", { amount: 650, category: "Personal care", date: "2026-12-14" }],
  ["dmart 3120 and some snacks", { amount: 3120, payee: "DMart", category: "Groceries" }],
  ["books for class 11 1,140", { amount: 1140, category: "Kids" }],
  ["lent rahul 2000", { amount: 2000, payee: "Rahul", income: false }],
  ["€30 museum", { refused: true }],
  ["tuition 3500 2 dec", { amount: 3500, category: "Kids", date: "2026-12-02" }],
];

export const RECEIPTS: Case[] = [
  ["AVENUE SUPERMARTS LTD\nDMart - Koramangala\n80 Feet Road, Bengaluru 560034\nGSTIN : 29AACCA8432H1ZQ\nTAX INVOICE\nBill No: 4410023918   Date: 14/12/2026 19:42\nTATA SALT 1KG  2  28.00  56.00\nAASHIRVAAD ATTA 5KG  1  265.00  265.00\nAMUL BUTTER 500G  1  285.00  285.00\nTotal Qty 4\nSub Total 606.00\nCGST 2.5% 7.21\nSGST 2.5% 7.21\nRound Off -0.42\nTotal 620.00\nVISA XXXX 7730", { amount: 620, payee: "DMart", category: "Groceries", account: "HDFC Millennia", date: "2026-12-14" }],
  ["To Truffles\n$340\nCompleted\n16 Dec 2026, 1:24 pm\nHDFC Bank 4821\nUPI transaction ID\n634512907745\nTo: TRUFFLES\nGoogle Pay • truffles.blr@okhdfcbank", { amount: 340, payee: "Truffles", category: "Eating out", account: "HDFC Savings", date: TODAY }],
  ["Paid to\nSri Lakshmi Medicals\n₹ 1,286\n15 December 2026 at 08:14 PM\nDebited from\nXXXXXX4821\nUTR: 651298004417\nPowered by PhonePe", { amount: 1286, payee: "Sri Lakshmi Medicals", category: "Health", account: "HDFC Savings", date: "2026-12-15" }],
  ["TRUE FITNESS PVT LTD\nKoramangala 5th Block\nRECEIPT\nMembership - 3 months\nPackage 6,000.00\nDiscount 1,500.00\nNet Payable 4,500.00\nAmount received 5,000.00\nChange 500.00\n11-12-2026", { amount: 4500, payee: "True Fitness", category: "Fitness", date: "2026-12-11" }],
  ["HPCL\nSRI BALAJI SERVICE STATION\nHOSUR ROAD\nProduct: PETROL\nRate/L 102.92\nVolume 19.43 L\nAmount Rs. 2000.00\nDate 13/12/26 Time 18:02\nThank you visit again", { amount: 2000, category: "Fuel", date: "2026-12-13" }],
  ["Your order\nMeghana Foods, Residency Road\nDelivered 12 Dec, 9:14 PM\nChicken Boneless Biryani x 2 ₹770\nItem total ₹770\nDelivery fee ₹35\nTaxes ₹44.25\nSwiggy One discount -₹35\nBill total ₹814.25\nPaid using ICICI card ending 4417", { amount: 814.25, payee: ["Meghana Foods", "Swiggy"], category: "Eating out", account: "ICICI Coral", date: "2026-12-12" }],
  ["BLUE BOTTLE COFFEE\n300 Webster St Oakland CA\nLatte 5.75\nCroissant 4.50\nTax 0.95\nTotal $11.20\nVisa 7730", { refused: true }],
  ["Dr. Meera Nair\nMBBS, MD (Paediatrics)\nConsultation charges\nReceived with thanks from Aarav\nRs 900/-\nDate: 10.12.2026", { amount: 900, payee: ["Dr. Meera Nair", "Meera Nair"], category: ["Health"], date: "2026-12-10" }],
  ["BESCOM\nElectricity Bill\nBilling period 10-Nov-2026 to 10-Dec-2026\nUnits 214\nFixed charges 220.00\nEnergy charges 1498.00\nArrears 0.00\nNet amount payable 1,863.00\nDue date 26-Dec-2026", { amount: 1863, payee: "BESCOM", category: "Electricity" }],
  ["NAIVEDYAM\nFINE SOUTH INDIAN\nHSR Layout Sector 7\nTable 12  Covers 3\nMASALA DOSA 2 260\nFILTER COFFEE 3 150\nRAVA IDLI 1 110\n520\nSC 5% 26\nGST 5% 27.30\nTOTAL 573\nCash\n16/12/2026", { amount: 573, payee: "Naivedyam", category: "Eating out", account: "Cash", date: TODAY }],
];

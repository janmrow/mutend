const times = ["09:00", "12:00"];
const prices = [8, 3];

const list = document.querySelector("#slots");
for (let i = 0; i < times.length; i += 1) {
  const item = document.createElement("li");
  item.setAttribute("data-testid", "slot");
  const time = document.createElement("span");
  time.textContent = times[i];
  const price = document.createElement("span");
  price.setAttribute("data-testid", "slot-price");
  price.textContent = `${prices[i]} EUR`;
  item.append(time, " — ", price);
  list.append(item);
}

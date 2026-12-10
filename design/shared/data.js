// Mock conversations for the design studies. Names and messages are placeholders.
window.PORT_DATA = {
  group: {
    title: "Тестова група", sub: "3 учасники", group: true,
    members: ["Аліса", "Боб", "Ви"],
    messages: [
      { k: "system", text: "Аліса створила групу «Тестова група»" },
      { k: "in", from: "Аліса", text: "Привіт усім! Тут будемо домовлятися про суботу.", time: "18:02" },
      { k: "in", from: "Боб", text: "Я за. О котрій збираємось?", time: "18:05" },
      { k: "out", text: "Пропоную о 12:00 біля фонтану.", time: "18:07" },
      { k: "in", from: "Аліса", text: "Підходить. Візьму термос з чаєм.", time: "18:09" },
    ],
  },
  alisa: {
    title: "Аліса", sub: "у мережі",
    messages: [
      { k: "in", text: "Ти бачив нові фото з поїздки?", time: "17:40" },
      { k: "out", text: "Ще ні, скинь, будь ласка.", time: "17:41" },
      { k: "in", text: "Зараз надішлю, вони чудові.", time: "17:42" },
    ],
  },
  bob: {
    title: "Боб", sub: "був у мережі о 16:20",
    messages: [
      { k: "out", text: "Дякую за допомогу з ноутбуком!", time: "16:12" },
      { k: "in", text: "Нема за що. Пиши, якщо знову зависне.", time: "16:20" },
    ],
  },
  family: {
    title: "Сім'я", sub: "4 учасники", group: true,
    members: ["Мама", "Тато", "Оксана", "Ви"],
    messages: [
      { k: "in", from: "Мама", text: "Не забудьте, в неділю обід у бабусі.", time: "вчора" },
      { k: "in", from: "Оксана", text: "Пам'ятаю, я привезу пиріг.", time: "вчора" },
    ],
  },
  oksana: {
    title: "Оксана", sub: "була у мережі вчора",
    messages: [{ k: "in", text: "Скинь, будь ласка, адресу ще раз.", time: "пн" }],
  },
};

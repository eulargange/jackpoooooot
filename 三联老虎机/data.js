// 奖品配置
// 注意：人员名单现在通过 Excel 导入，不再使用 participants 数组
const prizes = [
    {
        id: 1,
        name: "特等奖",
        image: "assets/prize_special.png",
        count: 1,
    },
    {
        id: 2,
        name: "一等奖",
        image: "assets/prize_1.png",
        count: 3,
    },
    {
        id: 3,
        name: "二等奖",
        image: "assets/prize_2.png",
        count: 5,
    },
    {
        id: 4,
        name: "三等奖",
        image: "assets/prize_3.png",
        count: 10,
    }
];

// 保留此变量定义，防止旧代码报错，但实际为空
const participants = [];

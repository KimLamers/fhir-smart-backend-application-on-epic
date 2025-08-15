import nodemailer from 'nodemailer'

const transporter = nodemailer.createTransport({
    host: 'smtp.ethereal.email',
    port: 587,
    auth: {
        user: 'elvie.abshire@ethereal.email',
        pass: '7n28qDa4C6FMu6d7Hv'
    }
});

transporter.sendMail({
    from: '"Sidharth Ramesh 👻" <learn@medblocks.com>', // sender address
    to: "participant-bootcamp@test.com", // list of receivers
    subject: "Hello from FHIR Bootcamp 🔥", // Subject line
    html: "Your Patient Camila Lopez is <b>completely fine</b>.<br/>Or <em>is she?</em>", // html body
}).then(info => console.log(info))
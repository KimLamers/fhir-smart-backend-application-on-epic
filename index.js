import fs from 'fs'
import jose from 'node-jose'
import { randomUUID } from "crypto"
import axios from 'axios';
import hyperquest from 'hyperquest';
import ndjson from 'ndjson';
import nodemailer from 'nodemailer'
import schedule from 'node-schedule'

const clientId = "5872a815-333b-435c-a031-e321c72126e9"
const tokenEndpoint = "https://fhir.epic.com/interconnect-fhir-oauth/oauth2/token"
const fhirBaseUrl = "https://fhir.epic.com/interconnect-fhir-oauth/api/FHIR/R4"
const groupId = "e3iabhmS8rsueyz7vaimuiaSmfGvi.QwjVXJANlPOgR83"

const createJWT = async (payload)=>{
    const ks = fs.readFileSync('keys.json');
    const keyStore = await jose.JWK.asKeyStore(ks.toString())
    const key = keyStore.get({use:'sig'})
    return jose.JWS.createSign({compact: true, fields: {"typ": "jwt"}},key)
        .update(JSON.stringify(payload))
        .final()
}

const generateExpiry = (minutes) => {
    return Math.round((new Date().getTime() + minutes * 60 * 1000) / 1000)
}

const makeTokenRequest = async () => {
    const jwt = await createJWT({
        "iss": clientId,
        "sub": clientId,
        "aud": tokenEndpoint,
        "jti": randomUUID(),
        "exp": generateExpiry(4),
    })
    console.log({jwt})
    const formParams = new URLSearchParams()
    formParams.set('grant_type', 'client_credentials')
    formParams.set('client_assertion_type', 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer')
    formParams.set('client_assertion', jwt)
    const tokenResponse = await axios.post(tokenEndpoint, formParams, {
        headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
        }})
    return tokenResponse.data
}

const kickOffBulkDataExport = async (accessToken) => {
    const bulkKickoffResponse = await axios.get(`${fhirBaseUrl}/Group/${groupId}/$export`,{
        params:  {
            _type: 'patient,observation',
            _typeFilter: 'Observation?category=laboratory',
        },
        headers: {
            Accept: 'application/fhir+json',
            Authorization: `Bearer ${accessToken}`,
            Prefer: 'respond-async'
        }
    })
    return bulkKickoffResponse.headers['content-location']
}

const pollAndWaitForExport = async (url, accessToken, secsToWait=5) => {
    try {
        const response = await axios.get(url, {
            headers: {
                Authorization: `Bearer ${accessToken}`,
            }
        })
        const progress = response.headers.get('X-Progress')
        const status = response.status
        const data = response.data
        console.log({url, status, progress, data})
        if (response.status === 200) {
            return response.data
        }
    } catch (e) {
        console.log("Error trying to get Bulk Request. Retrying...")
    }
    console.log(`waiting ${secsToWait} secs`)
    await new Promise(resolve => setTimeout(resolve, secsToWait * 1000))
    return await pollAndWaitForExport(url, accessToken, secsToWait)
}

const processBulkResponse = async (bundleResponse, accessToken, type, fn) => {
    const filteredOutputs = bundleResponse.output?.filter((output)=>output.type === type)
    const promises = filteredOutputs?.map((output) => {
        const url = output.url
        return new Promise((resolve) => {
            const stream =  hyperquest(url, {
                headers: {
                    Authorization: `Bearer ${accessToken}`,
                }
            })
                stream.pipe(ndjson.parse()).on('data', fn)
                stream.on('error', resolve)
                stream.on('end', resolve)
        })
    })
    return await Promise.all(promises)
}

const checkIfObservationIsNormal = (resource) => {
    const value = resource?.valueQuantity?.value
    if (!resource?.referenceRange) {
        return {isNormal: false, reason: "No reference range found"}
    }
    const referenceRangeLow = resource?.referenceRange?.[0]?.low?.value
    const referenceRangeHigh = resource?.referenceRange?.[0]?.high?.value
    if (!value || !referenceRangeLow || !referenceRangeHigh) {
        return {isNormal: false, reason: "Incomplete data"}
    }
    if (value >= referenceRangeLow && value <= referenceRangeHigh) {
        return {isNormal: true, reason: "Within reference range"}
    } else {
        return {isNormal: false, reason: "Outside reference range"}
    }
}

const main = async () => {
    console.log("Running main function")
    const tokenResponse = await makeTokenRequest()
    const accessToken = tokenResponse.access_token
    const contentLocation = await kickOffBulkDataExport(accessToken)
    const bulkDataResponse = await pollAndWaitForExport(contentLocation, accessToken, 30)

    const patients = {}
    await processBulkResponse(bulkDataResponse, accessToken, 'Patient', (resource)=>{
        patients[`Patient/${resource.id}`] = resource
    })

    let message = `Results of lab tests in sandbox (Date: ${new Date().toISOString()})\n`
    let abnormalObservations = ``
    let normalObservations = ``
    await processBulkResponse(bulkDataResponse, accessToken, 'Observation', (resource)=>{
        const {isNormal, reason} = checkIfObservationIsNormal(resource)
        const patient = patients[resource.subject.reference]
        if (isNormal) {
            normalObservations += `${resource.code.text}: ${resource?.valueQuantity?.value} - Reason: ${reason} - Patient Name: ${patient?.name?.[0]?.text}, Patient ID: ${patient?.id}\n`
        } else {
            abnormalObservations += `${resource.code.text} - Reason: ${reason} - Patient Name: ${patient?.name?.[0]?.text}, Patient ID: ${patient?.id}\n`
        }
    })

    message += 'Abnormal Observations:\n' + abnormalObservations + '\n\n'
    message += 'Normal Observations:\n' + normalObservations + '\n\n'

    const sendEmail = async (body) => {
        const transporter = nodemailer.createTransport({
            host: 'smtp.ethereal.email',
            port: 587,
            auth: {
                user: 'elvie.abshire@ethereal.email',
                pass: '7n28qDa4C6FMu6d7Hv'
            }
        });
        return await transporter.sendMail(body)
    }

    const emailAcknowledgement = await sendEmail({
        from: '"Sidharth Ramesh 👻" <learn@medblocks.com>',
        to: "participant-bootcamp@test.com",
        subject: `Lab Reports on ${new Date().toDateString()}`,
        text: message,
    })
    console.log("Email sent!", emailAcknowledgement)
}

schedule.scheduleJob('*/5 * * * *', main) // 0 20 * * * every day at 8pm


// patient: 'https://fhir.epic.com/interconnect-fhir-oauth/api/FHIR/BulkRequest/E8F3E51B790311F0A24F005056BECC4A/e3m82DHK5O5b-.P24QEaoYQ3',
// observation: 'https://fhir.epic.com/interconnect-fhir-oauth/api/FHIR/BulkRequest/E8F3E51B790311F0A24F005056BECC4A/eDzcHXmLmf89ak5YdUrKprg3',

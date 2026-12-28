import axios from "axios";
import dotenv from "dotenv";
dotenv.config();

const getHeaders = () => ({
  communication_secret: process.env.COMMUNICATION_SECRET || "",
  "x-service-secret": process.env.COMMUNICATION_SECRET || "",
});

export const serviceApi = {
  get: async <T>(url: string): Promise<T> => {
    const { data } = await axios.get(url, {
      headers: getHeaders(),
      timeout: 10000,
    });

    if (!data.success) {
      throw new Error(data.message);
    }

    return data.data;
  },

  post: async <T>(url: string, body?: any): Promise<T> => {
    const { data } = await axios.post(url, body, {
      headers: getHeaders(),
      timeout: 10000,
    });

    if (!data.success) {
      throw new Error(data.message);
    }

    return data.data;
  },
};

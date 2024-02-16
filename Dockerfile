FROM node:lts-alpine

RUN apk update

RUN apk add nginx pianobar screen nodejs bash openssl npm

WORKDIR /root

COPY . .

RUN chmod a+x /root/bin/*

RUN chmod a+x /root/Patiobar/install.sh

RUN /bin/bash -v /root/Patiobar/install.sh

#CMD ["/bin/sh /root/bin/pbstart"]
ENTRYPOINT sh /root/bin/pbstart

EXPOSE 3000
